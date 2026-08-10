(function exposeSyncEngine(root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.WatchTogetherSync = api;
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  "use strict";

  const DEFAULT_DRIFT_THRESHOLD_SECONDS = 0.45;
  const MAX_TRANSIT_TIME_MS = 10_000;
  const FORCE_SEEK_ACTIONS = new Set(["seeked", "play", "pause", "mediachange"]);

  function isNewerSequence(sequence, lastSequence) {
    return Number.isSafeInteger(sequence) && sequence >= 0 && sequence > lastSequence;
  }

  function normalizePlaybackRate(value) {
    const rate = Number(value);
    if (!Number.isFinite(rate) || rate <= 0) return 1;
    return Math.min(4, Math.max(0.25, rate));
  }

  function computePlaybackAdjustment(message, currentTime, now = Date.now(), options = {}) {
    if (!message || typeof message !== "object") return null;

    const position = Number(message.position);
    const sentAt = Number(message.sentAt);
    const localPosition = Number(currentTime);
    if (![position, sentAt, localPosition].every(Number.isFinite) || position < 0) return null;

    const rate = normalizePlaybackRate(message.playbackRate);
    const paused = Boolean(message.paused);
    const maximumTransitMs = Number(options.maximumTransitMs ?? MAX_TRANSIT_TIME_MS);
    const transitMs = paused
      ? 0
      : Math.min(Math.max(0, now - sentAt), Math.max(0, maximumTransitMs));
    const expectedPosition = Math.max(0, position + transitMs / 1_000 * rate);
    const drift = Math.abs(localPosition - expectedPosition);
    const threshold = Number(options.driftThresholdSeconds ?? DEFAULT_DRIFT_THRESHOLD_SECONDS);

    return {
      paused,
      rate,
      expectedPosition,
      drift,
      shouldSeek: drift > threshold || FORCE_SEEK_ACTIONS.has(message.action)
    };
  }

  return {
    DEFAULT_DRIFT_THRESHOLD_SECONDS,
    MAX_TRANSIT_TIME_MS,
    computePlaybackAdjustment,
    isNewerSequence,
    normalizePlaybackRate
  };
});
