-- =============================================================================
-- Migration 006 — the invariants the application was keeping by hand
--
-- The claim lifecycle was enforced only in claimService.js, so the database
-- accepted three 'approved' claims on one item, an 'approved' claim with no
-- decision, a 'completed' claim with no completion time, and a handover on a
-- rejected claim. Constraints marked NOT VALID are enforced for every new or
-- updated row without failing on historical data.
-- =============================================================================

-- One winner per item, enforced by the database.
create unique index if not exists claims_one_approved_idx
  on claims (item_id) where status = 'approved';

-- A decision has an author and a time; a completion has a time.
alter table claims drop constraint if exists claims_decided_ck;
alter table claims add constraint claims_decided_ck check (
  (status = 'pending' and decided_at is null)
  or (status in ('approved', 'rejected', 'completed') and decided_at is not null)
  or status = 'withdrawn'
) not valid;

alter table claims drop constraint if exists claims_completed_ck;
alter table claims add constraint claims_completed_ck
  check (status <> 'completed' or completed_at is not null) not valid;

alter table claims drop constraint if exists claims_handover_ck;
-- A completed claim legitimately keeps the handover it was collected under.
alter table claims add constraint claims_handover_ck
  check (
    status in ('approved', 'completed')
    or (handover_place is null and handover_at is null)
  ) not valid;

-- Nobody decides their own claim.
alter table claims drop constraint if exists claims_no_self_decide_ck;
alter table claims add constraint claims_no_self_decide_ck
  check (decided_by is null or decided_by <> claimant_id) not valid;

-- Lifecycle timestamps travel with the status.
alter table items drop constraint if exists items_returned_ck;
alter table items add constraint items_returned_ck
  check (status <> 'returned' or returned_at is not null) not valid;

alter table items drop constraint if exists items_closed_ck;
alter table items add constraint items_closed_ck
  check (status <> 'closed' or closed_at is not null) not valid;

-- jsonb columns are arrays; a single object used to 500 the item page.
alter table items drop constraint if exists items_images_array_ck;
alter table items add constraint items_images_array_ck
  check (jsonb_typeof(images) = 'array') not valid;

alter table claims drop constraint if exists claims_evidence_array_ck;
alter table claims add constraint claims_evidence_array_ck
  check (jsonb_typeof(evidence) = 'array') not valid;

-- Verification means a timestamp, not just a boolean.
alter table users drop constraint if exists users_verified_at_ck;
alter table users add constraint users_verified_at_ck
  check (not is_email_verified or email_verified_at is not null) not valid;

-- ---------------------------------------------------------------------------
-- Indexes for the queries that actually run
-- ---------------------------------------------------------------------------

-- The public reset endpoint looked tokens up by hash with no index at all.
create unique index if not exists password_reset_token_hash_idx
  on password_reset_tokens (token_hash);

-- The admin log screens sort the whole table on every page.
create index if not exists auth_events_created_idx on auth_events (created_at desc);
create index if not exists audit_created_idx on admin_audit_logs (created_at desc);
create index if not exists user_sessions_login_idx on user_sessions (login_at desc);

-- ---------------------------------------------------------------------------
-- Expiry is supplied by the database, not by one insert path
-- ---------------------------------------------------------------------------
update items set expires_at = created_at + interval '60 days' where expires_at is null;
alter table items alter column expires_at set default (now() + interval '60 days');
