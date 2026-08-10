const test = require("node:test");
const assert = require("node:assert/strict");
const {
  computePlaybackAdjustment,
  isNewerSequence,
  normalizePlaybackRate
} = require("../extension/shared/sync-engine");

test("sequence filtering accepts only newer non-negative safe integers", () => {
  assert.equal(isNewerSequence(3, 2), true);
  assert.equal(isNewerSequence(2, 2), false);
  assert.equal(isNewerSequence(-1, 2), false);
  assert.equal(isNewerSequence(3.5, 2), false);
});

test("playback adjustment compensates for network transit time", () => {
  const adjustment = computePlaybackAdjustment({
    action: "sync",
    position: 10,
    paused: false,
    playbackRate: 1.5,
    sentAt: 1_000
  }, 10, 1_200);

  assert.equal(adjustment.expectedPosition, 10.3);
  assert.equal(adjustment.rate, 1.5);
  assert.equal(adjustment.shouldSeek, false);
});

test("paused state does not advance while the message is in transit", () => {
  const adjustment = computePlaybackAdjustment({
    action: "pause",
    position: 20,
    paused: true,
    playbackRate: 1,
    sentAt: 1_000
  }, 21, 5_000);

  assert.equal(adjustment.expectedPosition, 20);
  assert.equal(adjustment.shouldSeek, true);
});

test("transit compensation is capped and invalid payloads are rejected", () => {
  const adjustment = computePlaybackAdjustment({
    action: "sync",
    position: 5,
    paused: false,
    playbackRate: 1,
    sentAt: 0
  }, 5, 60_000);

  assert.equal(adjustment.expectedPosition, 15);
  assert.equal(computePlaybackAdjustment({ position: "invalid", sentAt: 0 }, 0, 0), null);
});

test("playback rates are constrained to a browser-safe range", () => {
  assert.equal(normalizePlaybackRate("invalid"), 1);
  assert.equal(normalizePlaybackRate(-1), 1);
  assert.equal(normalizePlaybackRate(0.1), 0.25);
  assert.equal(normalizePlaybackRate(8), 4);
});
