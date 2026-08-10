importScripts("shared/reconnect-policy.js");

const sessions = new Map();
const reconnectPolicy = globalThis.WatchTogetherReconnect;

function normalizeBilibiliVideoUrl(value) {
  try {
    const url = new URL(value);
    const isBilibili = url.hostname === "bilibili.com" || url.hostname.endsWith(".bilibili.com");
    const isVideoPage = ["/video/", "/bangumi/play/", "/medialist/play/"].some((prefix) =>
      url.pathname.startsWith(prefix)
    );
    if (url.protocol !== "https:" || !isBilibili || !isVideoPage) return null;
    return url.href;
  } catch {
    return null;
  }
}

function sendToTab(tabId, message) {
  // A content script is briefly unavailable during navigation. The signaling
  // socket must stay alive so the room can be restored on the next page.
  return chrome.tabs.sendMessage(tabId, message).catch(() => undefined);
}

function getMediaKeyFromUrl(value) {
  const url = new URL(value);
  return `${url.pathname}|${url.searchParams.get("p") || "1"}`;
}

function closeSession(tabId, notify = true) {
  const session = sessions.get(tabId);
  if (!session) return;

  sessions.delete(tabId);
  session.intentionalClose = true;
  clearInterval(session.heartbeat);
  clearTimeout(session.reconnectTimer);

  if (
    session.socket?.readyState === WebSocket.OPEN ||
    session.socket?.readyState === WebSocket.CONNECTING
  ) {
    session.socket.close(1000, "Client left");
  }

  if (notify) {
    sendToTab(tabId, { type: "WT_SOCKET_CLOSED", reason: "已离开房间" });
  }
}

function scheduleReconnect(tabId, session) {
  if (sessions.get(tabId) !== session || session.intentionalClose) return;

  const attempt = session.reconnectAttempts + 1;
  if (attempt > reconnectPolicy.MAX_RECONNECT_ATTEMPTS) {
    sessions.delete(tabId);
    sendToTab(tabId, {
      type: "WT_SOCKET_CLOSED",
      reason: "信令服务器多次重连失败，请重新加入房间"
    });
    return;
  }

  session.reconnectAttempts = attempt;
  session.reconnecting = true;
  const delayMs = reconnectPolicy.getReconnectDelay(attempt);
  sendToTab(tabId, { type: "WT_SOCKET_RECONNECTING", attempt, delayMs });
  session.reconnectTimer = setTimeout(() => openSocket(tabId, session), delayMs);
}

function openSocket(tabId, session) {
  if (sessions.get(tabId) !== session || session.intentionalClose) return;

  clearInterval(session.heartbeat);
  clearTimeout(session.reconnectTimer);
  session.heartbeat = null;
  session.reconnectTimer = null;

  const socket = new WebSocket(session.signalUrl);
  session.socket = socket;

  socket.addEventListener("open", () => {
    if (sessions.get(tabId) !== session || session.socket !== socket) return;

    const isResume = session.reconnecting && Boolean(session.roomCode);
    socket.send(JSON.stringify({
      type: isResume || session.initialAction === "join" ? "join_room" : "create_room",
      roomCode: isResume ? session.roomCode : session.requestedRoomCode || undefined
    }));

    session.heartbeat = setInterval(() => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "heartbeat" }));
      }
    }, 20_000);
  });

  socket.addEventListener("message", (event) => {
    if (sessions.get(tabId) !== session || session.socket !== socket) return;

    try {
      const payload = JSON.parse(event.data);
      const wasReconnecting = session.reconnecting;
      if (payload.type === "room_created") {
        session.roomCode = payload.roomCode;
        session.role = "host";
        session.reconnecting = false;
        session.reconnectAttempts = 0;
      } else if (payload.type === "room_joined") {
        session.roomCode = payload.roomCode;
        session.role = "guest";
        session.reconnecting = false;
        session.reconnectAttempts = 0;
      } else if (payload.type === "peer_left") {
        session.role = "host";
      } else if (
        payload.type === "error" &&
        session.reconnecting &&
        payload.message === "邀请码不存在或已失效"
      ) {
        session.intentionalClose = true;
        sessions.delete(tabId);
        socket.close(1000, "Room expired");
        sendToTab(tabId, { type: "WT_SOCKET_CLOSED", reason: "原房间已失效，请重新创建房间" });
        return;
      } else if (payload.type === "error" && session.reconnecting) {
        socket.close(1012, "Room resume retry");
        return;
      }

      if (wasReconnecting && !session.reconnecting) {
        sendToTab(tabId, { type: "WT_SOCKET_RECONNECTED" });
      }
      sendToTab(tabId, { type: "WT_SERVER_MESSAGE", payload });
    } catch {
      sendToTab(tabId, { type: "WT_SOCKET_ERROR", message: "信令消息格式错误" });
    }
  });

  socket.addEventListener("error", () => {
    if (sessions.get(tabId) === session && !session.roomCode) {
      sendToTab(tabId, { type: "WT_SOCKET_ERROR", message: "无法连接信令服务器" });
    }
  });

  socket.addEventListener("close", (event) => {
    if (sessions.get(tabId) !== session || session.socket !== socket) return;

    clearInterval(session.heartbeat);
    session.heartbeat = null;
    session.socket = null;
    if (session.intentionalClose) return;

    if (session.roomCode) {
      scheduleReconnect(tabId, session);
      return;
    }

    sessions.delete(tabId);
    sendToTab(tabId, {
      type: "WT_SOCKET_CLOSED",
      reason: event.reason || "信令连接已断开"
    });
  });
}

function connect(tabId, url, action, roomCode, mediaKey) {
  closeSession(tabId, false);

  let parsed;
  try {
    parsed = new URL(url);
    if (!['ws:', 'wss:'].includes(parsed.protocol)) throw new Error();
  } catch {
    sendToTab(tabId, { type: "WT_SOCKET_ERROR", message: "信令服务器地址无效" });
    return;
  }

  const session = {
    socket: null,
    heartbeat: null,
    reconnectTimer: null,
    reconnectAttempts: 0,
    reconnecting: false,
    intentionalClose: false,
    signalUrl: parsed.href,
    initialAction: action,
    requestedRoomCode: roomCode || null,
    roomCode: null,
    role: null,
    mediaKey: typeof mediaKey === "string" ? mediaKey : null,
    expectedNavigationMediaKey: null
  };
  sessions.set(tabId, session);
  openSocket(tabId, session);
}

chrome.runtime.onMessage.addListener((message, sender) => {
  const tabId = sender.tab?.id;
  if (tabId === undefined) return;

  if (message.type === "WT_CONNECT") {
    connect(tabId, message.url, message.action, message.roomCode, message.mediaKey);
    return;
  }

  if (message.type === "WT_SIGNAL") {
    const socket = sessions.get(tabId)?.socket;
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "signal", payload: message.payload }));
    }
    return;
  }

  if (message.type === "WT_DISCONNECT") {
    closeSession(tabId);
    return;
  }

  if (message.type === "WT_CONTENT_READY") {
    const session = sessions.get(tabId);
    if (session?.roomCode) {
      const currentMediaKey = typeof message.mediaKey === "string" ? message.mediaKey : null;
      const followedExpectedNavigation = Boolean(
        currentMediaKey && currentMediaKey === session.expectedNavigationMediaKey
      );
      const announceMedia = Boolean(
        currentMediaKey &&
        session.mediaKey &&
        currentMediaKey !== session.mediaKey &&
        !followedExpectedNavigation
      );

      session.mediaKey = currentMediaKey || session.mediaKey;
      session.expectedNavigationMediaKey = null;
      sendToTab(tabId, {
        type: "WT_SESSION_RESTORED",
        roomCode: session.roomCode,
        role: session.role,
        announceMedia,
        socketConnected: session.socket?.readyState === WebSocket.OPEN && !session.reconnecting
      });
    }
    return;
  }

  if (message.type === "WT_MEDIA_CHANGED") {
    const session = sessions.get(tabId);
    if (session && typeof message.mediaKey === "string") {
      session.mediaKey = message.mediaKey;
    }
    return;
  }

  if (message.type === "WT_NAVIGATE") {
    const targetUrl = normalizeBilibiliVideoUrl(message.url);
    const session = sessions.get(tabId);
    if (!targetUrl || !session?.roomCode) {
      sendToTab(tabId, { type: "WT_SOCKET_ERROR", message: "无法安全地跳转到好友的视频" });
      return;
    }

    session.expectedNavigationMediaKey = getMediaKeyFromUrl(targetUrl);
    chrome.tabs.update(tabId, { url: targetUrl }).catch(() => {
      session.expectedNavigationMediaKey = null;
      sendToTab(tabId, { type: "WT_SOCKET_ERROR", message: "视频页面跳转失败" });
    });
  }
});

chrome.tabs.onRemoved.addListener((tabId) => closeSession(tabId, false));

chrome.action.onClicked.addListener((tab) => {
  if (tab.id !== undefined) sendToTab(tab.id, { type: "WT_TOGGLE_PANEL" });
});
