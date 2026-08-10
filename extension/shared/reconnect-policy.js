(function exposeReconnectPolicy(root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.WatchTogetherReconnect = api;
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  "use strict";

  const MAX_RECONNECT_ATTEMPTS = 6;
  const MAX_RECONNECT_DELAY_MS = 16_000;

  function getReconnectDelay(attempt, random = Math.random) {
    const normalizedAttempt = Math.max(1, Number(attempt) || 1);
    const baseDelay = Math.min(1_000 * 2 ** (normalizedAttempt - 1), MAX_RECONNECT_DELAY_MS);
    const jitter = 0.8 + Math.min(1, Math.max(0, random())) * 0.4;
    return Math.round(baseDelay * jitter);
  }

  return { MAX_RECONNECT_ATTEMPTS, MAX_RECONNECT_DELAY_MS, getReconnectDelay };
});
