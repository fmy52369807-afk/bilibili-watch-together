const { performance } = require("node:perf_hooks");
const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");
const { WebSocket } = require("ws");
const { createSignalingServer } = require("../server/server");

const LIFECYCLE_SAMPLES = Number(process.env.WT_BENCHMARK_LIFECYCLE || 100);
const RELAY_SAMPLES = Number(process.env.WT_BENCHMARK_RELAY || 500);
const HEALTH_SAMPLES = Number(process.env.WT_BENCHMARK_HEALTH || 500);

function percentile(values, fraction) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1);
  return Number(sorted[index].toFixed(3));
}

function summarize(values, failures = 0) {
  return {
    samples: values.length,
    failures,
    p50Ms: percentile(values, 0.5),
    p95Ms: percentile(values, 0.95),
    minMs: values.length ? Number(Math.min(...values).toFixed(3)) : null,
    maxMs: values.length ? Number(Math.max(...values).toFixed(3)) : null
  };
}

function openSocket(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const onOpen = () => { socket.off("error", onError); resolve(socket); };
    const onError = (error) => { socket.off("open", onOpen); reject(error); };
    socket.once("open", onOpen);
    socket.once("error", onError);
  });
}

function nextMessage(socket) {
  return new Promise((resolve, reject) => {
    const onMessage = (data) => { cleanup(); resolve(JSON.parse(data.toString())); };
    const onError = (error) => { cleanup(); reject(error); };
    const cleanup = () => { socket.off("message", onMessage); socket.off("error", onError); };
    socket.once("message", onMessage);
    socket.once("error", onError);
  });
}

async function closeSocket(socket) {
  if (!socket) return;
  socket.terminate();
  await new Promise((resolve) => setImmediate(resolve));
}

async function measureHealth(url, samples) {
  const values = [];
  let failures = 0;
  for (let index = 0; index < samples; index += 1) {
    const started = performance.now();
    try {
      const response = await fetch(`${url}/health`, { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      await response.arrayBuffer();
      values.push(performance.now() - started);
    } catch {
      failures += 1;
    }
  }
  return summarize(values, failures);
}

async function measureLifecycle(url, samples) {
  const values = [];
  let failures = 0;
  for (let index = 0; index < samples; index += 1) {
    let host;
    let guest;
    const started = performance.now();
    try {
      host = await openSocket(url);
      guest = await openSocket(url);
      host.send(JSON.stringify({ type: "create_room" }));
      const created = await nextMessage(host);
      if (created.type !== "room_created") throw new Error("room creation failed");
      const peerJoined = nextMessage(host);
      guest.send(JSON.stringify({ type: "join_room", roomCode: created.roomCode }));
      const joined = await nextMessage(guest);
      await peerJoined;
      if (joined.type !== "room_joined") throw new Error("room join failed");
      values.push(performance.now() - started);
    } catch {
      failures += 1;
    } finally {
      await closeSocket(host);
      await closeSocket(guest);
    }
  }
  return summarize(values, failures);
}

async function measureRelay(url, samples) {
  const host = await openSocket(url);
  const guest = await openSocket(url);
  try {
    host.send(JSON.stringify({ type: "create_room" }));
    const created = await nextMessage(host);
    const peerJoined = nextMessage(host);
    guest.send(JSON.stringify({ type: "join_room", roomCode: created.roomCode }));
    await Promise.all([nextMessage(guest), peerJoined]);

    const values = [];
    let failures = 0;
    for (let index = 0; index < samples; index += 1) {
      const started = performance.now();
      try {
        const message = nextMessage(guest);
        host.send(JSON.stringify({ type: "signal", payload: { description: { type: "offer", sdp: `bench-${index}` } } }));
        const received = await message;
        if (received.payload?.description?.sdp !== `bench-${index}`) throw new Error("relay mismatch");
        values.push(performance.now() - started);
      } catch {
        failures += 1;
      }
    }
    return summarize(values, failures);
  } finally {
    await closeSocket(host);
    await closeSocket(guest);
  }
}

function outputPath() {
  const argumentIndex = process.argv.indexOf("--output");
  return argumentIndex >= 0 ? process.argv[argumentIndex + 1] : null;
}

async function main() {
  if (![LIFECYCLE_SAMPLES, RELAY_SAMPLES, HEALTH_SAMPLES].every((value) => Number.isInteger(value) && value > 0)) {
    throw new Error("Benchmark sample counts must be positive integers");
  }

  const rssBefore = process.memoryUsage().rss;
  const app = createSignalingServer({
    port: 0,
    host: "127.0.0.1",
    maxConnectionsPerIp: 10_000,
    maxMessagesPerWindow: 100_000,
    maxRoomActionsPerWindow: 100_000
  });
  const address = await app.listen();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const wsUrl = `ws://127.0.0.1:${address.port}`;
  let report;
  try {
    const health = await measureHealth(baseUrl, HEALTH_SAMPLES);
    const lifecycle = await measureLifecycle(wsUrl, LIFECYCLE_SAMPLES);
    const relay = await measureRelay(wsUrl, RELAY_SAMPLES);
    report = {
      generatedAt: new Date().toISOString(),
      environment: {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        cpuCount: os.cpus().length,
        cpuModel: os.cpus()[0]?.model || "unknown",
        rssBeforeBytes: rssBefore,
        rssAfterBytes: process.memoryUsage().rss,
        rssDeltaBytes: process.memoryUsage().rss - rssBefore
      },
      scope: "localhost loopback signaling control plane; excludes public network, WebRTC ICE, TURN and DataChannel media sync",
      health,
      roomLifecycle: lifecycle,
      signalRelay: relay
    };
  } finally {
    await app.close();
  }

  const output = outputPath();
  if (output) {
    const absolute = path.resolve(output);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, `${JSON.stringify(report, null, 2)}\n`);
  }
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
