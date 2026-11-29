'use strict';

/**
 * Items: lost/found reports, public galleries, lifecycle.
 *
 * Public reads only ever see rows that are approved and not removed, and the
 * owner's email address is never part of a public response — only a display
 * name. Lifecycle changes go through an explicit transition map so a listing
 * cannot jump from "returned" back to "open" and confuse the claim flow.
 */

const { query, withTransaction } = require('../db/pool');
const { getConfig } = require('../config/env');
const mailer = require('./mailer');
const templates = require('./emailTemplates');
const logger = require('../lib/logger');
const { AppError, badRequest, forbidden, notFound, conflict } = require('../lib/errors');
const storage = require('./storage');

const CATEGORIES = [
  'Electronics',
  'Books',
  'ID Cards',
  'Bags',
  'Clothing',
  'Accessories',
  'Documents',
  'Keys',
  'Other',
];

const STATUSES = ['open', 'claimed', 'returned', 'closed', 'removed'];

/** Which lifecycle moves are legal, and who may perform them. */
const TRANSITIONS = {
  open: { closed: ['owner', 'admin'], returned: ['owner', 'admin'] },
  claimed: { returned: ['owner', 'admin'], open: ['admin'] },
  returned: { closed: ['owner', 'admin'] },
  closed: { open: ['admin'] },
  removed: { open: ['admin'] },
};

const PUBLIC_COLUMNS = `i.id, i.type, i.title, i.category, i.description, i.location,
  i.occurred_on, i.occurred_time, i.additional_info, i.status, i.images, i.view_count,
  i.returned_at, i.expires_at, i.created_at, i.updated_at, u.name as owner_name`;

function assertTransition(item, nextStatus, role) {
  const allowed = TRANSITIONS[item.status] || {};
  const actors = allowed[nextStatus];
  if (!actors) {
    throw conflict(`An item that is "${item.status}" cannot be marked "${nextStatus}"`);
  }
  if (!actors.includes(role)) {
    throw forbidden(`Only the ${actors.join(' or ')} can make that change`);
  }
}

function shapeItem(row) {
  if (!row) return null;
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    category: row.category,
    description: row.description,
    location: row.location,
    occurredOn: row.occurred_on,
    occurredTime: row.occurred_time,
    additionalInfo: row.additional_info,
    status: row.status,
    images: row.images || [],
    viewCount: row.view_count,
    returnedAt: row.returned_at,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    owner: { id: row.owner_id || null, name: row.owner_name || 'Campus member' },
    claimCount: row.claim_count !== undefined ? Number(row.claim_count) : undefined,
  };
}

/* --------------------------------- create ---------------------------------- */

async function createItem({ user, data, processedImages = [] }) {
  const images = await storage.saveImages(processedImages, storage.PUBLIC_PREFIX);
  const cfg = getConfig();
  const { rows } = await query(
    `insert into items (owner_id, type, title, category, description, location,
                        occurred_on, occurred_time, additional_info, images, moderation_status,
                        expires_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,'approved',
             now() + ($11 || ' days')::interval)
     returning id`,
    [
      user.id,
      data.type,
      data.title.trim(),
      data.category,
      data.description.trim(),
      data.location.trim(),
      data.occurredOn,
      data.occurredTime || null,
      data.additionalInfo ? data.additionalInfo.trim() : null,
      JSON.stringify(images),
      String(cfg.ITEM_EXPIRY_DAYS),
    ]
  );
  return getItem(rows[0].id, { viewer: user });
}

/* ---------------------------------- read ----------------------------------- */

async function listItems({ filters = {}, page = 1, limit = 12 }) {
  const params = [];
  // Expiry is a read-time predicate. The sweep only sets status='closed', which
  // every read path still treated as public, so an expired listing stayed
  // browsable, searchable and fetchable by id indefinitely.
  const where = [
    `i.moderation_status = 'approved'`,
    `i.status <> 'removed'`,
    `(i.expires_at is null or i.expires_at > now())`,
  ];

  if (filters.type) {
    params.push(filters.type);
    where.push(`i.type = $${params.length}`);
  }
  if (filters.category) {
    params.push(filters.category);
    where.push(`i.category = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    where.push(`i.status = $${params.length}`);
  }
  if (filters.location) {
    params.push(`%${filters.location}%`);
    where.push(`i.location ilike $${params.length}`);
  }
  if (filters.search) {
    params.push(filters.search);
    where.push(`i.search_vector @@ websearch_to_tsquery('english', $${params.length})`);
  }

  const whereSql = `where ${where.join(' and ')}`;
  // Always end with a unique column: created_at and occurred_on are not unique,
  // so offset paging duplicated some rows and skipped others.
  const order =
    filters.sort === 'oldest'
      ? 'i.created_at asc, i.id asc'
      : filters.sort === 'recent'
        ? 'i.occurred_on desc, i.id desc'
        : 'i.created_at desc, i.id desc';

  const countRes = await query(`select count(*)::int as n from items i ${whereSql}`, params);
  const total = countRes.rows[0].n;
  const pages = Math.max(1, Math.ceil(total / limit));
  // F17: a stale page number must not read as "nothing exists".
  const safePage = Math.min(Math.max(1, page), pages);
  const offset = (safePage - 1) * limit;

  const rows = await query(
    `select ${PUBLIC_COLUMNS}
       from items i
       join users u on u.id = i.owner_id
       ${whereSql}
      order by ${order}
      limit $${params.length + 1} offset $${params.length + 2}`,
    [...params, limit, offset]
  );

  return {
    items: rows.rows.map(shapeItem),
    page: safePage,
    limit,
    total,
    pages,
  };
}

async function getItem(id, { viewer = null } = {}) {
  const { rows } = await query(
    `select ${PUBLIC_COLUMNS}, i.owner_id, i.moderation_status,
            (select count(*) from claims c
               where c.item_id = i.id and c.status in ('pending', 'approved')) as claim_count
       from items i
       join users u on u.id = i.owner_id
      where i.id = $1`,
    [id]
  );
  const row = rows[0];
  if (!row) throw notFound('That item could not be found');

  const isOwner = viewer && viewer.id === row.owner_id;
  const isAdmin = viewer && viewer.role === 'admin';
  // Hidden means hidden: removed by the owner, or rejected by a moderator.
  if ((row.status === 'removed' || row.moderation_status !== 'approved') && !isOwner && !isAdmin) {
    throw notFound('That item could not be found');
  }

  if (!isOwner && !isAdmin) {
    await query(`update items set view_count = view_count + 1 where id = $1`, [id]);
  }

  const item = shapeItem(row);
  if (viewer) {
    const { rows: mine } = await query(
      `select id, status, created_at from claims
        where item_id = $1 and claimant_id = $2
        order by created_at desc limit 1`,
      [id, viewer.id]
    );
    item.myClaim = mine[0] ? { id: mine[0].id, status: mine[0].status } : null;
  }
  if (isOwner || isAdmin) {
    const { rows: claims } = await query(
      `select c.id, c.status, c.message, c.created_at, u.name as claimant_name
         from claims c join users u on u.id = c.claimant_id
        where c.item_id = $1 order by c.created_at desc`,
      [id]
    );
    item.claims = claims.map((c) => ({
      id: c.id,
      status: c.status,
      message: c.message,
      createdAt: c.created_at,
      claimantName: c.claimant_name,
    }));
  }
  item.isOwner = Boolean(isOwner);
  return item;
}

async function listMine(userId) {
  const { rows } = await query(
    `select ${PUBLIC_COLUMNS},
            (select count(*) from claims c where c.item_id = i.id and c.status = 'pending') as claim_count
       from items i join users u on u.id = i.owner_id
      where i.owner_id = $1 and i.status <> 'removed'
      order by i.created_at desc`,
    [userId]
  );
  return rows.map(shapeItem);
}

async function publicStats() {
  const { rows } = await query(
    `select
       count(*) filter (where status in ('open', 'claimed'))::int as total,
       count(*) filter (where type = 'lost' and status in ('open', 'claimed'))::int as lost,
       count(*) filter (where type = 'found' and status in ('open', 'claimed'))::int as found,
       count(*) filter (where status = 'returned')::int as returned
     from items
    where moderation_status = 'approved'
      and (expires_at is null or expires_at > now())`
  );
  return rows[0];
}

async function locationSuggestions() {
  const { rows } = await query(
    `select location, count(*)::int as n
       from items
      where moderation_status = 'approved'
        and status <> 'removed'
        and (expires_at is null or expires_at > now())
      group by location order by n desc limit 20`
  );
  return rows.map((r) => r.location);
}

/* --------------------------------- update ---------------------------------- */

async function updateItem(id, user, patch) {
  const { rows } = await query(`select owner_id, status, images from items where id = $1`, [id]);
  const item = rows[0];
  if (!item) throw notFound('That item could not be found');
  const isOwner = item.owner_id === user.id;
  if (!isOwner && user.role !== 'admin') throw forbidden('You can only edit your own reports');

  const sets = [];
  const values = [];
  const map = {
    title: 'title',
    type: 'type',
    category: 'category',
    description: 'description',
    location: 'location',
    occurredOn: 'occurred_on',
    occurredTime: 'occurred_time',
    additionalInfo: 'additional_info',
  };
  for (const [key, column] of Object.entries(map)) {
    if (patch[key] !== undefined) {
      values.push(patch[key] === '' ? null : patch[key]);
      sets.push(`${column} = $${values.length}`);
    }
  }
  if (!sets.length) return getItem(id, { viewer: user });

  values.push(id);
  await query(`update items set ${sets.join(', ')} where id = $${values.length}`, values);
  return getItem(id, { viewer: user });
}

async function setStatus(id, user, nextStatus) {
  const { rows } = await query(`select id, owner_id, status, type from items where id = $1`, [id]);
  const item = rows[0];
  if (!item) throw notFound('That item could not be found');
  const role = item.owner_id === user.id ? 'owner' : user.role === 'admin' ? 'admin' : 'other';
  if (role === 'other') throw forbidden('You can only change your own reports');

  assertTransition(item, nextStatus, role);

  // "returned" must not strand live claims. The owner is told to finish the
  // claim; an administrator may force it, but then the claims are closed in the
  // same transaction so the two records can never disagree (F6).
  const live = await query(
    `select id, status from claims
      where item_id = $1 and status in ('pending', 'approved')`,
    [id]
  );
  // Any move out of 'claimed' must settle the live claim, not only 'returned'.
  // Reopening a claimed listing (admin: claimed -> open) used to leave the
  // approved claim behind, so a second claim could be approved and completed for
  // the same item.
  // Closing an open listing that has a live claim strands it: decide() needs the
  // item to be 'open', complete() needs 'approved'. Treat 'closed' as terminal too.
  if (nextStatus === 'closed' && live.rowCount > 0 && role !== 'admin') {
    throw conflict('This listing has an open claim. Decide the claim before closing the listing.');
  }

  if (nextStatus === 'returned' && live.rowCount > 0 && role !== 'admin') {
    throw conflict(
      'This listing has an open claim. Complete the claim from your dashboard (or ask an administrator) instead of marking it returned directly.'
    );
  }

  const leavingClaimed = item.status === 'claimed' && nextStatus !== 'claimed';
  if (leavingClaimed && live.rowCount > 0 && nextStatus !== 'returned' && role !== 'admin') {
    throw conflict('This listing has an open claim. Ask an administrator to reopen it.');
  }
  if (leavingClaimed && live.rowCount > 0) {
    if (nextStatus === 'returned' && role !== 'admin') {
      throw conflict(
        'This listing has an open claim. Complete the claim from your dashboard (or ask an administrator) instead of marking it returned directly.'
      );
    }
    await withTransaction(async (client) => {
      await client.query(
        `update claims
            set status = case
                          when status = 'approved' and $2 = 'returned' then 'completed'
                          else 'rejected'
                        end,
                decision_note = coalesce(decision_note, $3),
                decided_at = coalesce(decided_at, now()),
                completed_at = case when status = 'approved' and $2 = 'returned' then now() else completed_at end
          where item_id = $1 and status in ('pending', 'approved')`,
        [id, nextStatus, nextStatus === 'returned'
          ? 'Listing marked returned by an administrator'
          : 'Listing reopened by an administrator']
      );
      const forced = await client.query(
        `update items set status = $2, returned_at = now() where id = $1 and status = $3`,
        [id, nextStatus, item.status]
      );
      if (!forced.rowCount) {
        throw conflict('This listing changed while you were editing it. Reload and try again.');
      }
    });
    return getItem(id, { viewer: user });
  }

  // Guarded by the status we validated against: if a claim approval changed the
  // item's status in the meantime, this updates nothing and we say so instead of
  // overwriting the newer state.
  const { rowCount } = await query(
    `update items
        set status = $2,
            returned_at = case when $2 = 'returned' then now() else returned_at end,
            closed_at = case when $2 = 'closed' then now() else closed_at end
      where id = $1 and status = $3`,
    [id, nextStatus, item.status]
  );
  if (!rowCount) {
    throw conflict('This listing changed while you were editing it. Reload and try again.');
  }
  return getItem(id, { viewer: user });
}

/** Soft delete: the row is kept (with its claim history) but disappears publicly. */
async function removeItem(id, user) {
  const { rows } = await query(`select owner_id from items where id = $1`, [id]);
  const item = rows[0];
  if (!item) throw notFound('That item could not be found');
  if (item.owner_id !== user.id && user.role !== 'admin') {
    throw forbidden('You can only delete your own reports');
  }
  await withTransaction(async (client) => {
    await client.query(
      `update items set status = 'removed', moderation_status = 'rejected' where id = $1`,
      [id]
    );
    await client.query(
      `update claims set status = 'rejected',
                        decision_note = coalesce(decision_note, 'Listing removed'),
                        decided_at = coalesce(decided_at, now())
        where item_id = $1 and status in ('pending', 'approved')`,
      [id]
    );
  });
  return { removed: true, id };
}

/**
 * Housekeeping for stale listings.
 *
 *  * warns owners a few days before their listing closes (once per listing)
 *  * closes listings that are past their expiry date
 *
 * Items that are claimed or already returned are left alone: a claim in flight
 * must never be closed out from under the two people involved.
 */
async function expireListings({ warnDays } = {}) {
  const cfg = getConfig();
  const days = warnDays === undefined ? cfg.ITEM_EXPIRY_WARN_DAYS : warnDays;

  const warnable = await query(
    `select i.id, i.title, i.owner_id, u.name as owner_name, u.email as owner_email,
            ceil(extract(epoch from (i.expires_at - now())) / 86400)::int as days_left
       from items i join users u on u.id = i.owner_id
      where i.status = 'open'
        and i.expiry_warned_at is null
        and i.expires_at > now()
        and i.expires_at <= now() + ($1 || ' days')::interval
      limit 200`,
    [String(days)]
  );

  let warned = 0;
  for (const row of warnable.rows) {
    try {
      await mailer.send({
        to: row.owner_email,
        ...templates.listingExpiringEmail({
          name: row.owner_name,
          itemTitle: row.title,
          daysLeft: Math.max(1, row.days_left),
          itemUrl: templates.absolute(`/item.html?id=${row.id}`),
        }),
      });
      await query(`update items set expiry_warned_at = now() where id = $1`, [row.id]);
      warned += 1;
    } catch (err) {
      logger.warn('expiry warning failed', { itemId: row.id, message: err.message });
    }
  }

  const closed = await query(
    `update items
        set status = 'closed', closed_at = now()
      where status = 'open' and expires_at is not null and expires_at <= now()
      returning id`
  );

  return { warned, closed: closed.rowCount };
}

module.exports = {
  expireListings,
  CATEGORIES,
  STATUSES,
  TRANSITIONS,
  createItem,
  listItems,
  getItem,
  listMine,
  publicStats,
  locationSuggestions,
  updateItem,
  setStatus,
  removeItem,
  shapeItem,
};
