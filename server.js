'use strict';

/**
 * CampusConnect server bootstrap.
 *
 * Fails fast on bad configuration, sweeps expired sessions/OTPs on a timer, and
 * shuts down gracefully so a deploy never cuts a request in half.
 */

const { buildConfig } = require('./src/config/env');

let cfg;
try {
  cfg = buildConfig(process.env);
} catch (err) {
  console.error(err.message);
  console.error('\nCopy .env.example to .env and fill in the values above.');
  process.exit(1);
}

const logger = require('./src/lib/logger');
const { createApp } = require('./src/app');
const { health, close } = require('./src/db/pool');
const { sweepSessions } = require('./src/services/authService');
const { expireListings } = require('./src/services/itemService');

async function main() {
  const db = await health().catch((err) => {
    logger.error('database unreachable at boot', { message: err.message });
    process.exit(1);
  });
  logger.info('database connected', { latencyMs: db.latencyMs });

  for (const warning of cfg.warnings || []) {
    logger.warn('configuration warning', { message: warning });
  }

  const app = createApp();
  const server = app.listen(cfg.PORT, () => {
    logger.info('server listening', { port: cfg.PORT, env: cfg.NODE_ENV, url: cfg.APP_URL });
  });

  // State plainly, once per boot, whether email can work at all. This is the
  // first line to read when sign-in codes do not arrive; it never blocks serving.
  require('./src/services/mailer').verifyTransport().catch(() => {});

  // Expire stale sessions and purge old OTP rows.
  const sweep = async () => {
    try {
      const sessions = await sweepSessions();
      if (sessions.expiredSessions || sessions.purgedOtps) {
        logger.info('housekeeping', sessions);
      }
    } catch (err) {
      logger.warn('session housekeeping failed', { message: err.message });
    }
    try {
      const items = await expireListings();
      if (items.warned || items.closed) logger.info('listing housekeeping', items);
    } catch (err) {
      logger.warn('listing housekeeping failed', { message: err.message });
    }
  };
  await sweep();
  const timer = setInterval(sweep, 10 * 60 * 1000);
  timer.unref();

  const shutdown = async (signal) => {
    logger.info('shutting down', { signal });
    server.close(async () => {
      await close();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  process.on('unhandledRejection', (reason) => {
    logger.error('unhandled promise rejection', { message: String(reason) });
  });
}

main().catch((err) => {
  logger.error('fatal startup error', { message: err.message });
  process.exit(1);
});
