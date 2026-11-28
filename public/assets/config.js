/* Runtime configuration for the browser.
 *
 * Single service: Express serves this folder AND the API, so apiBase stays empty
 * and every request is same-origin (no CORS, nothing to configure per deploy).
 *
 * Split deployment (pages on a static host, API elsewhere): set apiBase to the
 * API origin and add that origin to CORS_ORIGINS on the server.
 */
window.CAMPUS_CONFIG = {
  apiBase: '',
  siteName: 'CampusConnect',
  university: 'Sai University',
};
