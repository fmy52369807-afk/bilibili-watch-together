(() => {
  if (window.top !== window || document.getElementById("wt-root")) return;

  const DEFAULT_SIGNAL_URL = "wss://signalwatchtogether.xyz";
  const RTC_CONFIG = {
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" }
    ]
  };
  const syncEngine = globalThis.WatchTogetherSync;

  const state = {
    phase: "idle",
    roomCode: "",
    role: null,
    peer: null,
    channel: null,
    video: null,
    pendingIce: [],
    sequence: 0,
    lastRemoteSequence: -1,
    suppressUntil: 0,
    syncTimer: null,
    iceRestartTimer: null,
    iceRestartAttempts: 0,
    minimized: false,
    panelVisible: true,
    pendingMediaKey: null,
    pendingMediaUrl: null,
    dismissedMediaKey: null,
    authoritativeMediaKey: null,
    announceMediaOnOpen: false,
    ignoredRemoteMediaKey: null,
    turnIceServers: []
  };

  const root = document.createElement("aside");
  root.id = "wt-root";
  root.innerHTML = `
    <header class="wt-header">
      <div class="wt-brand"><span class="wt-mark">同</span><strong>哔哩一起看</strong></div>
      <div class="wt-header-actions">
        <span class="wt-status-dot" data-state="idle"></span>
        <button class="wt-icon-button" id="wt-minimize" title="收起" aria-label="收起">−</button>
      </div>
    </header>
    <main class="wt-body">
      <div class="wt-video-state"><span class="wt-video-dot"></span><span id="wt-video-label">正在查找播放器</span></div>

      <section id="wt-idle-view">
        <label class="wt-field">
          <span>信令服务器</span>
          <input id="wt-server-url" type="url" spellcheck="false" value="${DEFAULT_SIGNAL_URL}">
        </label>
        <button class="wt-primary" id="wt-create">创建房间</button>
        <div class="wt-divider"><span>或</span></div>
        <div class="wt-join-row">
          <input id="wt-room-input" maxlength="6" autocomplete="off" placeholder="输入邀请码" aria-label="邀请码">
          <button class="wt-secondary" id="wt-join">加入</button>
        </div>
      </section>

      <section id="wt-room-view" hidden>
        <div class="wt-room-code-wrap">
          <div><span class="wt-caption">邀请码</span><strong id="wt-room-code">------</strong></div>
          <button class="wt-copy" id="wt-copy">复制</button>
        </div>
        <div class="wt-peer-state">
          <span class="wt-peer-icon">2</span>
          <div><strong id="wt-connection-title">等待好友加入</strong><span id="wt-connection-detail">房间已创建</span></div>
        </div>
        <div class="wt-follow-prompt" id="wt-follow-prompt" hidden>
          <strong>好友切换了视频</strong>
          <span>是否前往同一个视频？</span>
          <div class="wt-follow-actions">
            <button class="wt-follow-confirm" id="wt-follow-confirm">前往</button>
            <button class="wt-follow-dismiss" id="wt-follow-dismiss">暂不</button>
          </div>
        </div>
        <button class="wt-danger" id="wt-leave">离开房间</button>
      </section>
    </main>
    <div class="wt-toast" id="wt-toast" role="status"></div>
  `;
  document.documentElement.appendChild(root);

  const elements = {
    body: root.querySelector(".wt-body"),
    dot: root.querySelector(".wt-status-dot"),
    minimize: root.querySelector("#wt-minimize"),
    videoLabel: root.querySelector("#wt-video-label"),
    serverUrl: root.querySelector("#wt-server-url"),
    idleView: root.querySelector("#wt-idle-view"),
    roomView: root.querySelector("#wt-room-view"),
    create: root.querySelector("#wt-create"),
    roomInput: root.querySelector("#wt-room-input"),
    join: root.querySelector("#wt-join"),
    roomCode: root.querySelector("#wt-room-code"),
    connectionTitle: root.querySelector("#wt-connection-title"),
    connectionDetail: root.querySelector("#wt-connection-detail"),
    followPrompt: root.querySelector("#wt-follow-prompt"),
    followConfirm: root.querySelector("#wt-follow-confirm"),
    followDismiss: root.querySelector("#wt-follow-dismiss"),
    copy: root.querySelector("#wt-copy"),
    leave: root.querySelector("#wt-leave"),
    toast: root.querySelector("#wt-toast")
  };

  let toastTimer;

  function showToast(message) {
    clearTimeout(toastTimer);
    elements.toast.textContent = message;
    elements.toast.classList.add("wt-toast-visible");
    toastTimer = setTimeout(() => elements.toast.classList.remove("wt-toast-visible"), 2600);
  }

  function setBusy(busy) {
    elements.create.disabled = busy;
    elements.join.disabled = busy;
    elements.create.textContent = busy ? "连接中..." : "创建房间";
  }

  function setConnectionUi(phase, detail) {
    state.phase = phase;
    elements.dot.dataset.state = phase;

    const labels = {
      waiting: ["等待好友加入", detail || "房间已创建"],
      connecting: ["正在建立 P2P 连接", detail || "交换连接信息"],
      connected: ["已与好友连接", detail || "播放状态同步中"],
      mismatch: ["视频不一致", detail || "连接保持中"],
      reconnecting: ["正在恢复连接", detail || "网络连接暂时中断"],
      failed: ["连接异常", detail || "请重新加入房间"]
    };

    if (labels[phase]) {
      [elements.connectionTitle.textContent, elements.connectionDetail.textContent] = labels[phase];
    }
  }

  function showRoom(roomCode) {
    state.roomCode = roomCode;
    elements.roomCode.textContent = roomCode;
    elements.idleView.hidden = true;
    elements.roomView.hidden = false;
    setBusy(false);
  }

  function showIdle() {
    elements.idleView.hidden = false;
    elements.roomView.hidden = true;
    elements.dot.dataset.state = "idle";
    state.phase = "idle";
    state.roomCode = "";
    state.role = null;
    setBusy(false);
  }

  function getVideo() {
    const selectors = [
      ".bpx-player-video-wrap video",
      ".bilibili-player-video video",
      "video"
    ];
    for (const selector of selectors) {
      const candidates = [...document.querySelectorAll(selector)];
      const video = candidates.find((candidate) => candidate.clientWidth > 320) || candidates[0];
      if (video) return video;
    }
    return null;
  }

  function getMediaKey() {
    const p = new URL(location.href).searchParams.get("p") || "1";
    return `${location.pathname}|${p}`;
  }

  function getMediaUrl() {
    const url = new URL(location.href);
    const part = url.searchParams.get("p");
    url.search = "";
    url.hash = "";
    if (part) url.searchParams.set("p", part);
    return url.href;
  }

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

  function hideFollowPrompt() {
    state.pendingMediaKey = null;
    state.pendingMediaUrl = null;
    elements.followPrompt.hidden = true;
    elements.followConfirm.disabled = false;
  }

  function showFollowPrompt(message) {
    const targetUrl = normalizeBilibiliVideoUrl(message.mediaUrl);
    if (!targetUrl || state.dismissedMediaKey === message.mediaKey) return;

    state.pendingMediaKey = message.mediaKey;
    state.pendingMediaUrl = targetUrl;
    elements.followPrompt.hidden = false;
  }

  function attachVideo(video) {
    if (state.video === video) return;

    if (state.video) {
      state.video.removeEventListener("play", onLocalVideoEvent);
      state.video.removeEventListener("pause", onLocalVideoEvent);
      state.video.removeEventListener("seeked", onLocalVideoEvent);
      state.video.removeEventListener("ratechange", onLocalVideoEvent);
    }

    state.video = video;
    if (!video) {
      elements.videoLabel.textContent = "未找到播放器";
      root.classList.remove("wt-video-ready");
      return;
    }

    elements.videoLabel.textContent = "播放器已就绪";
    root.classList.add("wt-video-ready");
    video.addEventListener("play", onLocalVideoEvent);
    video.addEventListener("pause", onLocalVideoEvent);
    video.addEventListener("seeked", onLocalVideoEvent);
    video.addEventListener("ratechange", onLocalVideoEvent);
  }

  function onLocalVideoEvent(event) {
    if (Date.now() < state.suppressUntil || state.channel?.readyState !== "open") return;
    sendPlaybackState(event.type);
  }

  function sendData(payload) {
    if (state.channel?.readyState !== "open") return;
    state.channel.send(JSON.stringify(payload));
  }

  function sendPlaybackState(action = "sync") {
    const video = state.video;
    if (!video) return;

    sendData({
      type: "playback_state",
      sequence: ++state.sequence,
      action,
      mediaKey: getMediaKey(),
      mediaUrl: getMediaUrl(),
      position: video.currentTime,
      paused: video.paused,
      playbackRate: video.playbackRate,
      sentAt: Date.now()
    });
  }

  async function applyPlaybackState(message) {
    const video = state.video;
    if (!video || !syncEngine.isNewerSequence(message.sequence, state.lastRemoteSequence)) return;
    state.lastRemoteSequence = message.sequence;

    if (message.mediaKey !== getMediaKey()) {
      if (state.ignoredRemoteMediaKey === message.mediaKey) return;
      if (state.authoritativeMediaKey === getMediaKey()) return;
      setConnectionUi("mismatch");
      showFollowPrompt(message);
      return;
    }

    state.authoritativeMediaKey = null;
    state.ignoredRemoteMediaKey = null;
    hideFollowPrompt();
    state.dismissedMediaKey = null;
    if (state.phase === "mismatch") setConnectionUi("connected");

    const adjustment = syncEngine.computePlaybackAdjustment(message, video.currentTime);
    if (!adjustment) return;
    const { rate, expectedPosition, shouldSeek } = adjustment;

    state.suppressUntil = Date.now() + 1_000;

    if (Math.abs(video.playbackRate - rate) > 0.01) video.playbackRate = rate;
    if (shouldSeek) {
      video.currentTime = expectedPosition;
    }

    if (message.paused) {
      if (!video.paused) video.pause();
    } else if (video.paused) {
      try {
        await video.play();
      } catch {
        showToast("自动播放被浏览器拦截");
      }
    }
  }

  function handleDataMessage(raw) {
    try {
      const message = JSON.parse(raw);
      if (message.type === "playback_state") applyPlaybackState(message);
      if (
        message.type === "media_response" &&
        message.requestedMediaKey === getMediaKey() &&
        typeof message.currentMediaKey === "string"
      ) {
        state.authoritativeMediaKey = null;
        state.ignoredRemoteMediaKey = message.currentMediaKey;
      }
    } catch {
      showToast("收到无法识别的同步消息");
    }
  }

  function closePeer() {
    clearInterval(state.syncTimer);
    clearTimeout(state.iceRestartTimer);
    state.syncTimer = null;
    state.iceRestartTimer = null;
    state.iceRestartAttempts = 0;
    state.channel?.close();
    state.peer?.close();
    state.channel = null;
    state.peer = null;
    state.pendingIce = [];
    state.lastRemoteSequence = -1;
  }

  function configureChannel(channel) {
    state.channel = channel;
    channel.addEventListener("message", (event) => handleDataMessage(event.data));
    channel.addEventListener("open", () => {
      clearTimeout(state.iceRestartTimer);
      state.iceRestartTimer = null;
      state.iceRestartAttempts = 0;
      setConnectionUi("connected");
      if (state.announceMediaOnOpen || state.authoritativeMediaKey === getMediaKey()) {
        sendPlaybackState("mediachange");
        state.announceMediaOnOpen = false;
      }
      if (state.role === "host") {
        sendPlaybackState("snapshot");
        clearInterval(state.syncTimer);
        state.syncTimer = setInterval(() => sendPlaybackState("sync"), 3_000);
      }
    });
    channel.addEventListener("close", () => {
      if (state.phase !== "idle" && state.phase !== "waiting") {
        setConnectionUi("failed", "P2P 通道已断开");
      }
    });
  }

  async function restartIceConnection() {
    const peer = state.peer;
    if (!peer || peer.connectionState === "closed" || state.role !== "host") return;
    if (state.iceRestartAttempts >= 3) {
      setConnectionUi("failed", "自动恢复失败，请重新加入房间");
      return;
    }

    state.iceRestartAttempts += 1;
    setConnectionUi("connecting", `正在进行第 ${state.iceRestartAttempts} 次网络恢复`);
    peer.restartIce();
    const offer = await peer.createOffer({ iceRestart: true });
    await peer.setLocalDescription(offer);
    chrome.runtime.sendMessage({ type: "WT_SIGNAL", payload: { description: peer.localDescription } });
    state.iceRestartTimer = setTimeout(() => {
      state.iceRestartTimer = null;
      if (peer !== state.peer || peer.connectionState === "connected") return;
      restartIceConnection().catch(() => setConnectionUi("failed", "P2P 网络恢复失败"));
    }, 8_000);
  }

  function scheduleIceRestart(peer, immediate = false) {
    if (peer !== state.peer) return;
    if (state.role !== "host") {
      setConnectionUi("reconnecting", "等待房主恢复 P2P 连接");
      return;
    }
    if (state.iceRestartTimer) return;
    setConnectionUi("reconnecting", "正在尝试恢复 P2P 连接");
    state.iceRestartTimer = setTimeout(() => {
      state.iceRestartTimer = null;
      if (peer !== state.peer || !["failed", "disconnected"].includes(peer.connectionState)) return;
      restartIceConnection().catch(() => setConnectionUi("failed", "P2P 网络恢复失败"));
    }, immediate ? 0 : 2_000);
  }

  function createPeer(offerer) {
    closePeer();
    const peer = new RTCPeerConnection({ iceServers: [...RTC_CONFIG.iceServers, ...state.turnIceServers] });
    state.peer = peer;

    peer.addEventListener("icecandidate", (event) => {
      if (event.candidate) {
        chrome.runtime.sendMessage({ type: "WT_SIGNAL", payload: { candidate: event.candidate } });
      }
    });

    peer.addEventListener("connectionstatechange", () => {
      if (peer !== state.peer) return;
      if (peer.connectionState === "connected") {
        clearTimeout(state.iceRestartTimer);
        state.iceRestartTimer = null;
        state.iceRestartAttempts = 0;
      } else if (peer.connectionState === "failed") {
        scheduleIceRestart(peer, true);
      } else if (peer.connectionState === "disconnected") {
        scheduleIceRestart(peer);
      }
    });

    peer.addEventListener("datachannel", (event) => configureChannel(event.channel));

    if (offerer) configureChannel(peer.createDataChannel("playback", { ordered: true }));
    return peer;
  }

  async function startOffer() {
    setConnectionUi("connecting");
    const peer = createPeer(true);
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    chrome.runtime.sendMessage({ type: "WT_SIGNAL", payload: { description: peer.localDescription } });
  }

  async function handleSignal(payload) {
    if (payload.description) {
      let peer = state.peer;
      if (payload.description.type === "offer") {
        setConnectionUi("connecting");
        if (!peer || peer.signalingState === "closed") peer = createPeer(false);
      }
      if (!peer) return;

      await peer.setRemoteDescription(payload.description);
      for (const candidate of state.pendingIce.splice(0)) await peer.addIceCandidate(candidate);

      if (payload.description.type === "offer") {
        const answer = await peer.createAnswer();
        await peer.setLocalDescription(answer);
        chrome.runtime.sendMessage({ type: "WT_SIGNAL", payload: { description: peer.localDescription } });
      }
      return;
    }

    if (payload.candidate) {
      if (state.peer?.remoteDescription) {
        await state.peer.addIceCandidate(payload.candidate);
      } else {
        state.pendingIce.push(payload.candidate);
      }
    }
  }

  function handleServerMessage(message) {
    switch (message.type) {
      case "room_created":
        state.turnIceServers = message.turn ? [message.turn] : [];
        state.role = "host";
        showRoom(message.roomCode);
        setConnectionUi("waiting");
        break;
      case "room_joined":
        state.turnIceServers = message.turn ? [message.turn] : [];
        state.role = "guest";
        showRoom(message.roomCode);
        setConnectionUi("connecting", "等待对方发起连接");
        break;
      case "peer_joined":
        startOffer().catch(() => setConnectionUi("failed", "无法创建 P2P 连接"));
        break;
      case "peer_left":
        closePeer();
        state.role = "host";
        setConnectionUi("waiting", "好友已离开");
        break;
      case "signal":
        handleSignal(message.payload).catch(() => setConnectionUi("failed", "连接信息交换失败"));
        break;
      case "error":
        showToast(message.message);
        if (!state.roomCode) showIdle();
        break;
    }
  }

  async function connect(action) {
    const url = elements.serverUrl.value.trim();
    const roomCode = elements.roomInput.value.trim().toUpperCase();

    if (action === "join" && !/^[A-Z0-9]{6}$/.test(roomCode)) {
      showToast("请输入 6 位邀请码");
      return;
    }

    try {
      const parsed = new URL(url);
      if (!["ws:", "wss:"].includes(parsed.protocol)) throw new Error();
    } catch {
      showToast("信令服务器地址无效");
      return;
    }

    setBusy(true);
    await chrome.storage.local.set({ signalUrl: url });
    chrome.runtime.sendMessage({ type: "WT_CONNECT", url, action, roomCode, mediaKey: getMediaKey() });
  }

  function leave() {
    chrome.runtime.sendMessage({ type: "WT_DISCONNECT" });
    closePeer();
    showIdle();
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === "WT_SERVER_MESSAGE") handleServerMessage(message.payload);
    if (message.type === "WT_SOCKET_ERROR") {
      showToast(message.message);
      if (!state.roomCode) showIdle();
    }
    if (message.type === "WT_SOCKET_CLOSED" && state.phase !== "idle") {
      closePeer();
      showIdle();
      showToast(message.reason);
    }
    if (message.type === "WT_SOCKET_RECONNECTING" && state.phase !== "idle") {
      closePeer();
      const seconds = Math.max(1, Math.ceil(message.delayMs / 1_000));
      setConnectionUi("reconnecting", `${seconds} 秒后重试信令连接`);
    }
    if (message.type === "WT_SESSION_RESTORED") {
      state.role = message.role;
      state.announceMediaOnOpen = Boolean(message.announceMedia);
      if (message.announceMedia) state.authoritativeMediaKey = getMediaKey();
      showRoom(message.roomCode);
      if (message.socketConnected === false) {
        setConnectionUi("reconnecting", "正在恢复信令连接");
      } else {
        setConnectionUi("connecting", "正在恢复房间连接");
        startOffer().catch(() => setConnectionUi("failed", "无法恢复 P2P 连接"));
      }
    }
    if (message.type === "WT_TOGGLE_PANEL") {
      state.panelVisible = !state.panelVisible;
      root.hidden = !state.panelVisible;
    }
  });

  elements.create.addEventListener("click", () => connect("create"));
  elements.join.addEventListener("click", () => connect("join"));
  elements.roomInput.addEventListener("input", () => {
    elements.roomInput.value = elements.roomInput.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  });
  elements.roomInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") connect("join");
  });
  elements.leave.addEventListener("click", leave);
  elements.followConfirm.addEventListener("click", () => {
    if (!state.pendingMediaUrl) return;
    elements.followConfirm.disabled = true;
    sendData({
      type: "media_response",
      requestedMediaKey: state.pendingMediaKey,
      currentMediaKey: getMediaKey(),
      accepted: true
    });
    chrome.runtime.sendMessage({ type: "WT_NAVIGATE", url: state.pendingMediaUrl });
  });
  elements.followDismiss.addEventListener("click", () => {
    sendData({
      type: "media_response",
      requestedMediaKey: state.pendingMediaKey,
      currentMediaKey: getMediaKey(),
      accepted: false
    });
    state.dismissedMediaKey = state.pendingMediaKey;
    hideFollowPrompt();
    setConnectionUi("mismatch", "已选择留在当前视频");
  });
  elements.copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(state.roomCode);
      showToast("邀请码已复制");
    } catch {
      const input = document.createElement("textarea");
      input.value = state.roomCode;
      root.appendChild(input);
      input.select();
      document.execCommand("copy");
      input.remove();
      showToast("邀请码已复制");
    }
  });
  elements.minimize.addEventListener("click", () => {
    state.minimized = !state.minimized;
    root.classList.toggle("wt-minimized", state.minimized);
    elements.minimize.textContent = state.minimized ? "+" : "−";
    elements.minimize.title = state.minimized ? "展开" : "收起";
  });

  let drag = null;
  root.querySelector(".wt-header").addEventListener("pointerdown", (event) => {
    if (event.target.closest("button")) return;
    const bounds = root.getBoundingClientRect();
    drag = { offsetX: event.clientX - bounds.left, offsetY: event.clientY - bounds.top };
    root.setPointerCapture(event.pointerId);
  });
  root.addEventListener("pointermove", (event) => {
    if (!drag) return;
    const left = Math.max(8, Math.min(window.innerWidth - root.offsetWidth - 8, event.clientX - drag.offsetX));
    const top = Math.max(8, Math.min(window.innerHeight - root.offsetHeight - 8, event.clientY - drag.offsetY));
    root.style.left = `${left}px`;
    root.style.top = `${top}px`;
    root.style.right = "auto";
  });
  root.addEventListener("pointerup", () => { drag = null; });
  root.addEventListener("pointercancel", () => { drag = null; });

  chrome.storage.local.get({ signalUrl: DEFAULT_SIGNAL_URL }).then(({ signalUrl }) => {
    let resolvedSignalUrl = DEFAULT_SIGNAL_URL;
    try {
      const parsed = new URL(signalUrl);
      const localDevelopment = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
      resolvedSignalUrl = parsed.protocol === "ws:" && !localDevelopment
        ? DEFAULT_SIGNAL_URL
        : parsed.href;
    } catch {
      // Invalid or obsolete saved values fall back to the production endpoint.
    }
    elements.serverUrl.value = resolvedSignalUrl;
    if (resolvedSignalUrl !== signalUrl) {
      chrome.storage.local.set({ signalUrl: resolvedSignalUrl });
    }
  });

  attachVideo(getVideo());
  let observedMediaKey = getMediaKey();
  let scanScheduled = false;
  const observer = new MutationObserver(() => {
    if (scanScheduled) return;
    scanScheduled = true;
    setTimeout(() => {
      scanScheduled = false;
      attachVideo(getVideo());
    }, 250);
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  setInterval(() => {
    attachVideo(getVideo());
    const mediaKey = getMediaKey();
    if (mediaKey !== observedMediaKey) {
      observedMediaKey = mediaKey;
      state.dismissedMediaKey = null;
      state.ignoredRemoteMediaKey = null;
      state.authoritativeMediaKey = mediaKey;
      hideFollowPrompt();
      chrome.runtime.sendMessage({ type: "WT_MEDIA_CHANGED", mediaKey });
      sendPlaybackState("mediachange");
    }
  }, 1_000);

  chrome.runtime.sendMessage({ type: "WT_CONTENT_READY", mediaKey: getMediaKey() });
})();
