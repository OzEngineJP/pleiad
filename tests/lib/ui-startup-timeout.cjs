const DEFAULT_STARTUP_TIMEOUT_MS = 45000;

function startupDeadlineMs(env = process.env, now = Date.now()) {
  const raw = env.PLEIAD_SMOKE_UI_DEADLINE_MS;
  if (raw == null || raw === '') return now + DEFAULT_STARTUP_TIMEOUT_MS;
  const deadline = Number(raw);
  if (!Number.isFinite(deadline)) return now + DEFAULT_STARTUP_TIMEOUT_MS;
  return Math.floor(deadline);
}

function startupTimeoutMs(env = process.env, now = Date.now()) {
  return Math.max(1, Math.floor(startupDeadlineMs(env, now) - now));
}

module.exports = { DEFAULT_STARTUP_TIMEOUT_MS, startupDeadlineMs, startupTimeoutMs };
