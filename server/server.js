const http = require("node:http");
const crypto = require("node:crypto");
const { WebSocketServer, WebSocket } = require("ws");

const ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const ROOM_CODE_LENGTH = 6;
const MAX_MESSAGE_BYTES = 64 * 1024;
const DEFAULT_MAX_CONNECTIONS_PER_IP = 10;
const DEFAULT_MAX_MESSAGES_PER_WINDOW = 120;
const DEFAULT_MESSAGE_WINDOW_MS = 10_000;
const DEFAULT_MAX_ROOM_ACTIONS_PER_WINDOW = 10;
const DEFAULT_ROOM_ACTION_WINDOW_MS = 60_000;
const ALLOWED_SIGNAL_KEYS = new Set(["description", "candidate"]);

class RoomRegistry {
  constructor() {
    this.rooms = new Map();
  }

  create(peer) {
    this.leave(peer);
    let roomCode;
    do roomCode = createRoomCode(); while (this.rooms.has(roomCode));

    this.rooms.set(roomCode, new Set([peer]));
    peer.roomCode = roomCode;
    return roomCode;
  }

  join(peer, roomCode) {
    const normalized = String(roomCode || "").trim().toUpperCase();
    const room = this.rooms.get(normalized);

    if (!room) return { ok: false, message: "邀请码不存在或已失效" };
    if (room.size >= 2) return { ok: false, message: "房间人数已满" };

    this.leave(peer);
    const existingPeer = room.values().next().value;
    room.add(peer);
    peer.roomCode = normalized;
    return { ok: true, roomCode: normalized, existingPeer };
  }

  other(peer) {
    const room = this.rooms.get(peer.roomCode);
    if (!room) return null;
    return [...room].find((candidate) => candidate !== peer) || null;
  }

  leave(peer) {
    if (!peer.roomCode) return null;
    const roomCode = peer.roomCode;
    const room = this.rooms.get(roomCode);
    peer.roomCode = null;
    if (!room) return null;

    room.delete(peer);
    const remainingPeer = room.values().next().value || null;
    if (room.size === 0) this.rooms.delete(roomCode);
    return remainingPeer;
  }
}

function createRoomCode() {
  let code = "";
  for (let index = 0; index < ROOM_CODE_LENGTH; index += 1) {
    code += ROOM_ALPHABET[crypto.randomInt(ROOM_ALPHABET.length)];
  }
  return code;
}

function send(socket, message) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function validateSignal(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  const keys = Object.keys(payload);
  return keys.length === 1 && ALLOWED_SIGNAL_KEYS.has(keys[0]);
}

function consumeWindow(limit, now) {
  if (now - limit.startedAt >= limit.windowMs) {
    limit.startedAt = now;
    limit.count = 0;
  }
  limit.count += 1;
  return limit.count <= limit.maximum;
}

function getClientIp(request, trustProxy) {
  if (trustProxy) {
    const forwarded = request.headers["x-forwarded-for"];
    if (forwarded) return String(forwarded).split(",", 1)[0].trim();
  }
  return request.socket.remoteAddress || "unknown";
}

function createTurnCredentials(secret, options = {}) {
  if (!secret) return null;
  const ttlSeconds = Number(options.ttlSeconds ?? 3_600);
  const username = `${Math.floor(Date.now() / 1_000) + ttlSeconds}:watch-together`;
  const credential = crypto.createHmac("sha1", secret).update(username).digest("base64");
  const urls = options.urls || [
    "turn:signalwatchtogether.xyz:3478?transport=udp",
    "turn:signalwatchtogether.xyz:3478?transport=tcp"
  ];
  return { urls, username, credential };
}

function renderPrometheusMetrics(metrics, registry, now = Date.now()) {
  const uptimeSeconds = Math.max(0, Math.floor((now - metrics.startedAt) / 1_000));
  const values = {
    watch_together_uptime_seconds: uptimeSeconds,
    watch_together_active_connections: metrics.activeConnections,
    watch_together_active_rooms: registry.rooms.size,
    watch_together_websocket_connections_total: metrics.websocketConnectionsTotal,
    watch_together_messages_received_total: metrics.messagesReceivedTotal,
    watch_together_rooms_created_total: metrics.roomsCreatedTotal,
    watch_together_room_joins_total: metrics.roomJoinsTotal,
    watch_together_signals_relayed_total: metrics.signalsRelayedTotal,
    watch_together_rate_limit_rejections_total: metrics.rateLimitRejectionsTotal,
    watch_together_errors_total: metrics.errorsTotal
  };
  const gauges = new Set([
    "watch_together_uptime_seconds",
    "watch_together_active_connections",
    "watch_together_active_rooms"
  ]);

  return `${Object.entries(values).map(([name, value]) =>
    `# TYPE ${name} ${gauges.has(name) ? "gauge" : "counter"}\n${name} ${value}`
  ).join("\n")}\n`;
}

function createSignalingServer(options = {}) {
  const port = Number(options.port ?? process.env.PORT ?? 8787);
  const host = options.host ?? process.env.HOST ?? "0.0.0.0";
  const trustProxy = options.trustProxy ?? process.env.TRUST_PROXY === "1";
  const maxConnectionsPerIp = Number(options.maxConnectionsPerIp ?? DEFAULT_MAX_CONNECTIONS_PER_IP);
  const maxMessagesPerWindow = Number(options.maxMessagesPerWindow ?? DEFAULT_MAX_MESSAGES_PER_WINDOW);
  const messageWindowMs = Number(options.messageWindowMs ?? DEFAULT_MESSAGE_WINDOW_MS);
  const maxRoomActionsPerWindow = Number(options.maxRoomActionsPerWindow ?? DEFAULT_MAX_ROOM_ACTIONS_PER_WINDOW);
  const roomActionWindowMs = Number(options.roomActionWindowMs ?? DEFAULT_ROOM_ACTION_WINDOW_MS);
  const turnSecret = options.turnSecret ?? process.env.TURN_SECRET;
  const turnUrls = options.turnUrls ?? process.env.TURN_URLS?.split(",").map((url) => url.trim()).filter(Boolean);
  const logger = options.logger === undefined ? (require.main === module ? console : null) : options.logger;
  const registry = new RoomRegistry();
  const connectionCounts = new Map();
  const metrics = {
    startedAt: Date.now(),
    activeConnections: 0,
    websocketConnectionsTotal: 0,
    messagesReceivedTotal: 0,
    roomsCreatedTotal: 0,
    roomJoinsTotal: 0,
    signalsRelayedTotal: 0,
    rateLimitRejectionsTotal: 0,
    errorsTotal: 0
  };
  const logEvent = (level, event, details = {}) => {
    const writer = logger?.[level] || logger?.log;
    if (typeof writer === "function") {
      writer.call(logger, JSON.stringify({ timestamp: new Date().toISOString(), level, event, ...details }));
    }
  };
  const server = http.createServer((request, response) => {
    if (request.url === "/health") {
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(JSON.stringify({
        ok: true,
        uptimeSeconds: Math.max(0, Math.floor((Date.now() - metrics.startedAt) / 1_000)),
        connections: metrics.activeConnections,
        rooms: registry.rooms.size
      }));
      return;
    }
    if (request.url === "/metrics") {
      response.writeHead(200, {
        "content-type": "text/plain; version=0.0.4; charset=utf-8",
        "cache-control": "no-store"
      });
      response.end(renderPrometheusMetrics(metrics, registry));
      return;
    }
    response.writeHead(404).end();
  });

  const webSocketServer = new WebSocketServer({ server, maxPayload: MAX_MESSAGE_BYTES });
  const turnCredentials = () => createTurnCredentials(turnSecret, { urls: turnUrls });
  const heartbeatTimer = setInterval(() => {
    for (const socket of webSocketServer.clients) {
      if (!socket.isAlive) {
        socket.terminate();
        continue;
      }
      socket.isAlive = false;
      socket.ping();
    }
  }, 30_000);
  heartbeatTimer.unref();

  webSocketServer.on("connection", (socket, request) => {
    const clientIp = getClientIp(request, trustProxy);
    const connectionCount = connectionCounts.get(clientIp) || 0;
    if (connectionCount >= maxConnectionsPerIp) {
      metrics.rateLimitRejectionsTotal += 1;
      metrics.errorsTotal += 1;
      send(socket, { type: "error", message: "当前网络连接数过多，请稍后重试" });
      logEvent("warn", "rate_limit.connections", { activeConnections: metrics.activeConnections });
      socket.close(1008, "connection limit exceeded");
      return;
    }
    connectionCounts.set(clientIp, connectionCount + 1);

    socket.id = crypto.randomUUID();
    socket.roomCode = null;
    socket.isAlive = true;
    socket.rateLimits = {
      messages: { maximum: maxMessagesPerWindow, windowMs: messageWindowMs, startedAt: Date.now(), count: 0 },
      roomActions: { maximum: maxRoomActionsPerWindow, windowMs: roomActionWindowMs, startedAt: Date.now(), count: 0 }
    };
    metrics.activeConnections += 1;
    metrics.websocketConnectionsTotal += 1;
    logEvent("info", "websocket.connected", { clientId: socket.id, activeConnections: metrics.activeConnections });
    socket.on("pong", () => { socket.isAlive = true; });
    socket.on("error", (error) => {
      // Protocol errors such as oversized frames must not become uncaught
      // EventEmitter errors that terminate the signaling process.
      logEvent("warn", "websocket.error", { clientId: socket.id, code: error.code || "UNKNOWN" });
    });

    socket.on("message", (raw, isBinary) => {
      metrics.messagesReceivedTotal += 1;
      const now = Date.now();
      if (!consumeWindow(socket.rateLimits.messages, now)) {
        metrics.rateLimitRejectionsTotal += 1;
        metrics.errorsTotal += 1;
        send(socket, { type: "error", message: "消息过于频繁，请稍后重试" });
        logEvent("warn", "rate_limit.messages", { clientId: socket.id });
        socket.close(1008, "message rate limit exceeded");
        return;
      }

      if (isBinary) {
        metrics.errorsTotal += 1;
        send(socket, { type: "error", message: "不支持二进制消息" });
        return;
      }

      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        metrics.errorsTotal += 1;
        send(socket, { type: "error", message: "消息格式错误" });
        return;
      }

      if (!message || typeof message !== "object" || Array.isArray(message)) {
        metrics.errorsTotal += 1;
        send(socket, { type: "error", message: "消息格式错误" });
        return;
      }

      if (message.type === "heartbeat") return;

      if (message.type === "create_room") {
        if (!consumeWindow(socket.rateLimits.roomActions, now)) {
          metrics.rateLimitRejectionsTotal += 1;
          metrics.errorsTotal += 1;
          send(socket, { type: "error", message: "房间操作过于频繁，请稍后重试" });
          logEvent("warn", "rate_limit.room_actions", { clientId: socket.id });
          return;
        }
        const previousPeer = registry.leave(socket);
        if (previousPeer) send(previousPeer, { type: "peer_left" });
        const roomCode = registry.create(socket);
        metrics.roomsCreatedTotal += 1;
        logEvent("info", "room.created", { clientId: socket.id, activeRooms: registry.rooms.size });
        send(socket, { type: "room_created", roomCode, peerId: socket.id, turn: turnCredentials() });
        return;
      }

      if (message.type === "join_room") {
        if (!consumeWindow(socket.rateLimits.roomActions, now)) {
          metrics.rateLimitRejectionsTotal += 1;
          metrics.errorsTotal += 1;
          send(socket, { type: "error", message: "房间操作过于频繁，请稍后重试" });
          logEvent("warn", "rate_limit.room_actions", { clientId: socket.id });
          return;
        }
        const result = registry.join(socket, message.roomCode);
        if (!result.ok) {
          metrics.errorsTotal += 1;
          send(socket, { type: "error", message: result.message });
          return;
        }
        metrics.roomJoinsTotal += 1;
        logEvent("info", "room.joined", { clientId: socket.id, activeRooms: registry.rooms.size });
        send(socket, { type: "room_joined", roomCode: result.roomCode, peerId: socket.id, turn: turnCredentials() });
        send(result.existingPeer, { type: "peer_joined", peerId: socket.id });
        return;
      }

      if (message.type === "signal") {
        if (!validateSignal(message.payload)) {
          metrics.errorsTotal += 1;
          send(socket, { type: "error", message: "连接信息无效" });
          return;
        }
        const otherPeer = registry.other(socket);
        if (!otherPeer) {
          metrics.errorsTotal += 1;
          send(socket, { type: "error", message: "好友尚未加入" });
          return;
        }
        metrics.signalsRelayedTotal += 1;
        send(otherPeer, { type: "signal", payload: message.payload });
        return;
      }

      metrics.errorsTotal += 1;
      send(socket, { type: "error", message: "未知消息类型" });
    });

    socket.on("close", (code) => {
      const remainingConnections = (connectionCounts.get(clientIp) || 1) - 1;
      if (remainingConnections > 0) connectionCounts.set(clientIp, remainingConnections);
      else connectionCounts.delete(clientIp);
      metrics.activeConnections = Math.max(0, metrics.activeConnections - 1);
      const remainingPeer = registry.leave(socket);
      if (remainingPeer) send(remainingPeer, { type: "peer_left" });
      logEvent("info", "websocket.closed", {
        clientId: socket.id,
        code,
        activeConnections: metrics.activeConnections
      });
    });
  });

  function listen() {
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.off("error", reject);
        resolve(server.address());
      });
    });
  }

  function close() {
    clearInterval(heartbeatTimer);
    for (const socket of webSocketServer.clients) socket.terminate();
    return new Promise((resolve) => webSocketServer.close(() => server.close(resolve)));
  }

  return { server, webSocketServer, registry, metrics, listen, close };
}

if (require.main === module) {
  const signalingServer = createSignalingServer();
  signalingServer.listen().then((address) => {
    console.log(`Signaling server listening on ws://${address.address}:${address.port}`);
  });
}

module.exports = {
  RoomRegistry,
  createRoomCode,
  createSignalingServer,
  createTurnCredentials,
  renderPrometheusMetrics,
  validateSignal
};
