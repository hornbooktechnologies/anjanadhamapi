const env = require("../config/env");

const MAX_SESSION_SECONDS = 15 * 60;

function getDemoSessionSeconds(email) {
  const demo = env.demoLogin;
  if (!demo?.email || email?.trim().toLowerCase() !== demo.email || !Number.isFinite(demo.endsAt)) {
    return 0;
  }

  const secondsRemaining = Math.floor((demo.endsAt - Date.now()) / 1000);
  return Math.max(0, Math.min(secondsRemaining, MAX_SESSION_SECONDS));
}

module.exports = { getDemoSessionSeconds };
