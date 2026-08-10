const test = require("node:test");
const assert = require("node:assert/strict");
const {
  MAX_RECONNECT_ATTEMPTS,
  MAX_RECONNECT_DELAY_MS,
  getReconnectDelay
} = require("../extension/shared/reconnect-policy");

test("reconnect delays grow exponentially and are capped", () => {
  assert.equal(getReconnectDelay(1, () => 0.5), 1_000);
  assert.equal(getReconnectDelay(2, () => 0.5), 2_000);
  assert.equal(getReconnectDelay(5, () => 0.5), 16_000);
  assert.equal(getReconnectDelay(20, () => 0.5), MAX_RECONNECT_DELAY_MS);
  assert.equal(MAX_RECONNECT_ATTEMPTS, 6);
});

test("reconnect jitter stays within twenty percent", () => {
  assert.equal(getReconnectDelay(3, () => 0), 3_200);
  assert.equal(getReconnectDelay(3, () => 1), 4_800);
});
