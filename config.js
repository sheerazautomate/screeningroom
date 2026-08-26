// ScreeningRoom dashboard config.
//
// Paste your deployed backend's Web App /exec URL below (Apps Script
// editor -> Deploy -> Manage deployments). This is the same URL used by
// the vCompress admin dashboard -- both talk to the same Code.gs/Admin.gs
// backend, just with different frontends.
//
// No admin key: this dashboard is intentionally public, gated only by the
// obscurity of this URL -- same posture as the vCompress dashboard. See
// README.md for what that tradeoff means and where to add a check back in
// if it's ever needed.

window.DASHBOARD_CONFIG = {
  API_URL: 'PASTE_YOUR_DEPLOYED_GAS_WEB_APP_URL_HERE' // ends in /exec
};
