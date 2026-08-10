const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { WebSocket } = require("ws");
const { createRoomCode, createSignalingServer, createTurnCredentials, validateSignal } = require("../server/server");

function nextMessage(socket) {
  return new Promise((resolve, reject) => {
    const onMessage = (data) => {
      cleanup();
      resolve(JSON.parse(data.toString()));
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      socket.off("message", onMessage);
      socket.off("error", onError);
    };
    socket.on("message", onMessage);
    socket.on("error", onError);
  });
}

function openSocket(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    socket.once("open", () => resolve(socket));
    socket.once("error", reject);
  });
}

function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => resolve({ statusCode: response.statusCode, body }));
    }).on("error", reject);
  });
}

test("room codes avoid ambiguous characters", () => {
  for (let index = 0; index < 100; index += 1) {
    assert.match(createRoomCode(), /^[A-HJ-NP-Z2-9]{6}$/);
  }
});

test("signal payload validation only accepts SDP or ICE", () => {
  assert.equal(validateSignal({ description: { type: "offer", sdp: "test" } }), true);
  assert.equal(validateSignal({ candidate: { candidate: "test" } }), true);
  assert.equal(validateSignal({ playback: { position: 10 } }), false);
  assert.equal(validateSignal({ description: {}, extra: true }), false);
});

test("TURN credentials use an expiring HMAC username", () => {
  const credentials = createTurnCredentials("test-secret", { ttlSeconds: 600, urls: ["turn:test:3478"] });
  assert.deepEqual(credentials.urls, ["turn:test:3478"]);
  assert.match(credentials.username, /^\d+:watch-together$/);
  assert.match(credentials.credential, /^[A-Za-z0-9+/]+=*$/);
  assert.equal(createTurnCredentials(""), null);
});

test("room creation includes TURN credentials when configured", async (t) => {
  const app = createSignalingServer({
    port: 0,
    host: "127.0.0.1",
    turnSecret: "test-secret",
    turnUrls: ["turn:test:3478"]
  });
  const address = await app.listen();
  t.after(() => app.close());
  const socket = await openSocket(`ws://127.0.0.1:${address.port}`);
  t.after(() => socket.terminate());

  socket.send(JSON.stringify({ type: "create_room" }));
  const created = await nextMessage(socket);
  assert.equal(created.type, "room_created");
  assert.deepEqual(created.turn.urls, ["turn:test:3478"]);
  assert.match(created.turn.username, /^\d+:watch-together$/);
});

test("health and Prometheus endpoints expose operational state", async (t) => {
  const app = createSignalingServer({ port: 0, host: "127.0.0.1" });
  const address = await app.listen();
  t.after(() => app.close());
  const socket = await openSocket(`ws://127.0.0.1:${address.port}`);
  t.after(() => socket.terminate());

  socket.send(JSON.stringify({ type: "create_room" }));
  await nextMessage(socket);

  const health = await get(`http://127.0.0.1:${address.port}/health`);
  assert.equal(health.statusCode, 200);
  const healthPayload = JSON.parse(health.body);
  assert.equal(healthPayload.ok, true);
  assert.equal(healthPayload.connections, 1);
  assert.equal(healthPayload.rooms, 1);
  assert.ok(Number.isInteger(healthPayload.uptimeSeconds));
  assert.ok(healthPayload.uptimeSeconds >= 0);

  const metrics = await get(`http://127.0.0.1:${address.port}/metrics`);
  assert.equal(metrics.statusCode, 200);
  assert.match(metrics.body, /# TYPE watch_together_active_connections gauge/);
  assert.match(metrics.body, /# TYPE watch_together_rooms_created_total counter/);
  assert.match(metrics.body, /watch_together_active_connections 1/);
  assert.match(metrics.body, /watch_together_rooms_created_total 1/);
});

test("two peers can create, join, and relay signaling", async (t) => {
  const app = createSignalingServer({ port: 0, host: "127.0.0.1" });
  const address = await app.listen();
  t.after(() => app.close());
  const url = `ws://127.0.0.1:${address.port}`;
  const host = await openSocket(url);
  const guest = await openSocket(url);
  t.after(() => host.terminate());
  t.after(() => guest.terminate());

  host.send(JSON.stringify({ type: "create_room" }));
  const created = await nextMessage(host);
  assert.equal(created.type, "room_created");

  const hostJoined = nextMessage(host);
  guest.send(JSON.stringify({ type: "join_room", roomCode: created.roomCode }));
  const [joined, peerJoined] = await Promise.all([nextMessage(guest), hostJoined]);
  assert.equal(joined.type, "room_joined");
  assert.equal(peerJoined.type, "peer_joined");

  const relayed = nextMessage(guest);
  host.send(JSON.stringify({
    type: "signal",
    payload: { description: { type: "offer", sdp: "example" } }
  }));
  assert.deepEqual(await relayed, {
    type: "signal",
    payload: { description: { type: "offer", sdp: "example" } }
  });
});

test("rooms reject a third peer", async (t) => {
  const app = createSignalingServer({ port: 0, host: "127.0.0.1" });
  const address = await app.listen();
  t.after(() => app.close());
  const url = `ws://127.0.0.1:${address.port}`;
  const sockets = await Promise.all([openSocket(url), openSocket(url), openSocket(url)]);
  t.after(() => sockets.forEach((socket) => socket.terminate()));

  sockets[0].send(JSON.stringify({ type: "create_room" }));
  const created = await nextMessage(sockets[0]);
  const peerJoined = nextMessage(sockets[0]);
  sockets[1].send(JSON.stringify({ type: "join_room", roomCode: created.roomCode }));
  await Promise.all([nextMessage(sockets[1]), peerJoined]);

  sockets[2].send(JSON.stringify({ type: "join_room", roomCode: created.roomCode }));
  assert.deepEqual(await nextMessage(sockets[2]), { type: "error", message: "房间人数已满" });
});

test("remaining peer keeps the room after the other peer leaves", async (t) => {
  const app = createSignalingServer({ port: 0, host: "127.0.0.1" });
  const address = await app.listen();
  t.after(() => app.close());
  const url = `ws://127.0.0.1:${address.port}`;
  const host = await openSocket(url);
  const firstGuest = await openSocket(url);
  t.after(() => host.terminate());

  host.send(JSON.stringify({ type: "create_room" }));
  const created = await nextMessage(host);
  const initialJoinNotice = nextMessage(host);
  firstGuest.send(JSON.stringify({ type: "join_room", roomCode: created.roomCode }));
  await Promise.all([nextMessage(firstGuest), initialJoinNotice]);

  const leaveNotice = nextMessage(host);
  firstGuest.close();
  assert.equal((await leaveNotice).type, "peer_left");

  const secondGuest = await openSocket(url);
  t.after(() => secondGuest.terminate());
  const secondJoinNotice = nextMessage(host);
  secondGuest.send(JSON.stringify({ type: "join_room", roomCode: created.roomCode }));
  const [joinedAgain, peerJoinedAgain] = await Promise.all([nextMessage(secondGuest), secondJoinNotice]);
  assert.equal(joinedAgain.type, "room_joined");
  assert.equal(peerJoinedAgain.type, "peer_joined");
});

test("connections from one IP are capped", async (t) => {
  const app = createSignalingServer({
    port: 0,
    host: "127.0.0.1",
    maxConnectionsPerIp: 1
  });
  const address = await app.listen();
  t.after(() => app.close());
  const url = `ws://127.0.0.1:${address.port}`;
  const first = await openSocket(url);
  const second = new WebSocket(url);
  const rejection = nextMessage(second);
  await new Promise((resolve, reject) => {
    second.once("open", resolve);
    second.once("error", reject);
  });
  t.after(() => first.terminate());
  t.after(() => second.terminate());

  assert.deepEqual(await rejection, {
    type: "error",
    message: "当前网络连接数过多，请稍后重试"
  });
});

test("room operations are rate limited", async (t) => {
  const app = createSignalingServer({
    port: 0,
    host: "127.0.0.1",
    maxRoomActionsPerWindow: 1,
    roomActionWindowMs: 60_000
  });
  const address = await app.listen();
  t.after(() => app.close());
  const socket = await openSocket(`ws://127.0.0.1:${address.port}`);
  t.after(() => socket.terminate());

  socket.send(JSON.stringify({ type: "create_room" }));
  assert.equal((await nextMessage(socket)).type, "room_created");
  socket.send(JSON.stringify({ type: "create_room" }));
  assert.deepEqual(await nextMessage(socket), {
    type: "error",
    message: "房间操作过于频繁，请稍后重试"
  });
});

test("message rate limits close abusive connections", async (t) => {
  const app = createSignalingServer({
    port: 0,
    host: "127.0.0.1",
    maxMessagesPerWindow: 1,
    messageWindowMs: 60_000
  });
  const address = await app.listen();
  t.after(() => app.close());
  const socket = await openSocket(`ws://127.0.0.1:${address.port}`);
  t.after(() => socket.terminate());

  const rejection = nextMessage(socket);
  socket.send(JSON.stringify({ type: "heartbeat" }));
  socket.send(JSON.stringify({ type: "heartbeat" }));
  assert.deepEqual(await rejection, {
    type: "error",
    message: "消息过于频繁，请稍后重试"
  });
});

test("messages larger than 64 KiB are rejected", async (t) => {
  const app = createSignalingServer({ port: 0, host: "127.0.0.1" });
  const address = await app.listen();
  t.after(() => app.close());
  const socket = await openSocket(`ws://127.0.0.1:${address.port}`);
  t.after(() => socket.terminate());

  const closed = new Promise((resolve) => socket.once("close", resolve));
  socket.send("x".repeat(65 * 1024));
  assert.equal(await closed, 1009);
});

test("null JSON messages are rejected without breaking the connection", async (t) => {
  const app = createSignalingServer({ port: 0, host: "127.0.0.1" });
  const address = await app.listen();
  t.after(() => app.close());
  const socket = await openSocket(`ws://127.0.0.1:${address.port}`);
  t.after(() => socket.terminate());

  socket.send("null");
  assert.deepEqual(await nextMessage(socket), { type: "error", message: "消息格式错误" });
  socket.send(JSON.stringify({ type: "create_room" }));
  assert.equal((await nextMessage(socket)).type, "room_created");
});
