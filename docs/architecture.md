# 哔哩一起看：项目架构说明

## 1. 项目定位

哔哩一起看是一个面向 Chromium 浏览器的 Bilibili 双人同步播放扩展。两名用户通过 6 位邀请码进入同一房间，服务器完成房间匹配以及 WebRTC SDP/ICE 信令转发，连接建立后，播放状态通过 WebRTC DataChannel 在浏览器之间直接传输。

项目不代理视频流。Bilibili 视频仍由双方浏览器分别向 Bilibili 获取，因此服务器带宽只用于信令和必要的 TURN 中继。

## 2. 总体架构

```mermaid
flowchart LR
    subgraph A[用户 A 浏览器]
        A1[Content Script\n播放器检测、悬浮面板、状态同步]
        A2[MV3 Service Worker\nWSS 会话、页面跳转、信令转发]
        A1 <--> A2
    end

    subgraph Cloud[云服务器]
        N[Nginx\nTLS 终止、WSS 反向代理、连接限制]
        S[Node.js 信令服务\n房间管理、SDP/ICE 转发、临时 TURN 凭据]
        T[coturn\n严格 NAT 下的数据中继]
        N -->|127.0.0.1:8787| S
    end

    subgraph B[用户 B 浏览器]
        B2[MV3 Service Worker]
        B1[Content Script]
        B2 <--> B1
    end

    A2 <-->|WSS 443| N
    B2 <-->|WSS 443| N
    A1 <-->|WebRTC DataChannel：播放状态| B1
    A1 -.->|P2P 失败时 TURN 中继| T
    B1 -.->|P2P 失败时 TURN 中继| T
```

### 核心设计原则

- 控制面与数据面分离：服务器处理房间和连接协商，播放状态走 P2P。
- 最小隐私暴露：服务器看不到播放、暂停、进度和倍速消息。
- 页面跳转不断房：WSS 会话由扩展后台维护，Content Script 重新注入后恢复房间。
- 渐进式网络兼容：优先 STUN 建立直连，失败时使用 coturn 中继。

## 3. 代码目录

```text
watch together/
├─ extension/
│  ├─ manifest.json             # Manifest V3 配置与权限
│  ├─ content.js                # 页面 UI、播放器控制、WebRTC 与同步算法
│  ├─ content.css               # 悬浮面板样式
│  ├─ background.js             # Service Worker、WSS 会话与安全跳转
│  ├─ shared/
│  │  ├─ sync-engine.js         # 可测试的播放时间校准与序列号策略
│  │  └─ reconnect-policy.js    # 指数退避重连策略
│  └─ icons/                    # SVG 源图、渲染脚本和多尺寸图标
├─ server/
│  ├─ server.js                 # HTTP 健康检查与 WebSocket 信令服务
│  └─ nginx.signalwatchtogether.conf
├─ deploy/
│  ├─ watch-together-signaling.service
│  ├─ nginx-watch-together-limits.conf
│  ├─ turnserver.conf
│  └─ install-turn.sh
├─ test/
│  ├─ server.test.js            # 信令服务集成测试
│  ├─ sync-engine.test.js       # 同步算法边界测试
│  └─ reconnect-policy.test.js  # 重连策略测试
├─ scripts/
│  ├─ check-project.js           # Manifest 引用与 JavaScript 语法检查
│  └─ build-extension.js         # 可重复的扩展打包与 SHA-256 生成
├─ .github/workflows/ci.yml      # 自动检查、测试、打包与 artifact 上传
├─ package.json
└─ README.md
```

## 4. 模块职责

### 4.1 Content Script

`extension/content.js` 运行在 Bilibili 页面中，是客户端的核心业务层：

- 使用多个选择器发现 Bilibili `<video>` 元素，并通过 MutationObserver 适配动态页面。
- 注入可拖动、可收起的房间面板，处理创建、加入、离开和视频跳转确认。
- 监听 `play`、`pause`、`seeked`、`ratechange` 事件并生成统一播放状态。
- 创建 RTCPeerConnection 和有序 DataChannel，处理 Offer、Answer 与 ICE Candidate。
- P2P 连接失败后由房主最多执行 3 次 ICE Restart，另一端等待重新协商。
- 接收远端状态后校准进度、暂停状态和倍速。
- 根据 URL pathname 与分 P 参数生成 `mediaKey`，检测双方视频是否一致。

### 4.2 Background Service Worker

`extension/background.js` 将页面生命周期与信令连接解耦：

- 以浏览器标签页 ID 为键维护 WSS 会话。
- 在 Content Script 与信令服务器之间转发 SDP/ICE。
- 每 20 秒发送应用层心跳，保持 Manifest V3 WebSocket 会话活跃。
- 信令意外断开后保留房间状态，按带抖动的指数退避自动重连，最多尝试 6 次。
- Bilibili 页面跳转时保留房间，新的 Content Script 就绪后恢复会话。
- 仅允许跳转到 HTTPS 的 Bilibili 视频、番剧或播放列表页面，阻止任意 URL 跳转。
- 标签页关闭时释放 WebSocket 与定时器。

### 4.3 Node.js 信令服务

`server/server.js` 基于原生 HTTP 模块和 `ws`：

- `GET /health` 返回服务状态与当前房间数。
- RoomRegistry 使用内存 Map 管理双人房间，创建和加入平均为 O(1)。
- 生成避开易混淆字符的 6 位邀请码。
- 仅转发 `description` 或 `candidate` 两类 WebRTC 信令载荷。
- 用户离开后通知另一端，并保留仍有用户的房间。
- 使用 HMAC-SHA1 按 coturn REST 认证规范生成 1 小时临时凭据。

服务不保存账户、播放记录或长期房间数据，进程重启后临时房间自然失效。

### 4.4 Nginx、systemd 与 coturn

- Nginx：承接公网 80/443，完成 TLS/WSS 升级并反向代理到 `127.0.0.1:8787`。
- systemd：开机自动启动信令服务，异常退出后 5 秒重启。
- coturn：监听 TCP/UDP 3478，使用 UDP 49160-49200 作为中继端口范围。
- Node 服务与 coturn 共享 TURN Secret，但只向客户端下发短期用户名和签名，不暴露长期密钥。

服务端还提供 `/health` 和 Prometheus 格式 `/metrics`，记录活跃连接、房间、信令转发、限流拒绝和错误计数；日志使用 JSON 事件格式，不记录房间码和客户端 IP。

## 5. 核心通信流程

### 5.1 创建房间与建立 P2P

```mermaid
sequenceDiagram
    participant A as 用户 A
    participant SA as A 的 Service Worker
    participant S as 信令服务器
    participant SB as B 的 Service Worker
    participant B as 用户 B

    A->>SA: WT_CONNECT(create)
    SA->>S: create_room
    S-->>SA: room_created(roomCode, TURN)
    B->>SB: WT_CONNECT(join, roomCode)
    SB->>S: join_room
    S-->>SB: room_joined(TURN)
    S-->>SA: peer_joined
    A->>A: createOffer()
    A->>S: SDP Offer
    S->>B: SDP Offer
    B->>B: createAnswer()
    B->>S: SDP Answer
    S->>A: SDP Answer
    A<<->>B: ICE Candidate 交换
    A<<->>B: 建立有序 DataChannel
```

信令服务器在 DataChannel 建立后不参与播放同步，但 WSS 保持连接，以便处理重连和好友离开事件。

### 5.2 播放状态同步

DataChannel 消息结构：

```json
{
  "type": "playback_state",
  "sequence": 12,
  "action": "play",
  "mediaKey": "/video/BV...|1",
  "mediaUrl": "https://www.bilibili.com/video/BV...",
  "position": 83.42,
  "paused": false,
  "playbackRate": 1.5,
  "sentAt": 1786350000000
}
```

同步算法：

1. 任一端发生播放、暂停、拖动或倍速变化时立即发送状态。
2. 房主播放期间每 3 秒发送一次周期快照，避免误差长期累积。
3. 接收端通过单调递增的 `sequence` 丢弃乱序或重复消息。
4. 播放状态下使用 `sentAt` 估算网络传输期间前进的时间：`预期进度 = position + 网络耗时 × 倍速`。
5. 进度偏差超过 450 ms，或事件属于播放、暂停、拖动时，修正 `currentTime`。
6. 设置 1 秒抑制窗口，避免远端修正再次触发本地事件并形成消息回环。

同步计算已抽离到 `extension/shared/sync-engine.js`，Node.js 测试可以直接验证延迟补偿、倍速范围、无效载荷和序列号边界。

### 5.3 视频不一致与安全跳转

1. 双方用 `pathname + p参数` 标识当前视频或分 P。
2. 收到不同 `mediaKey` 时停止应用播放状态，并显示跳转确认。
3. 用户同意后，Content Script 请求 Service Worker 执行导航。
4. Service Worker 校验协议、Bilibili 域名和允许的页面路径后更新标签页 URL。
5. 页面重载期间 WSS 仍由 Service Worker 持有；新 Content Script 发送 `WT_CONTENT_READY` 后恢复房间和 P2P。

## 6. 协议划分

### WebSocket 信令消息

| 方向 | 消息 | 用途 |
| --- | --- | --- |
| 客户端 -> 服务端 | `create_room` | 创建双人房间 |
| 客户端 -> 服务端 | `join_room` | 使用邀请码加入 |
| 双向 | `signal` | 转发 SDP 或 ICE |
| 客户端 -> 服务端 | `heartbeat` | 维持后台 WSS 活跃 |
| 服务端 -> 客户端 | `room_created` / `room_joined` | 返回房间、角色与 TURN 配置 |
| 服务端 -> 客户端 | `peer_joined` / `peer_left` | 对端状态通知 |
| 服务端 -> 客户端 | `error` | 校验、限流或房间错误 |

### WebRTC DataChannel 消息

| 消息 | 用途 |
| --- | --- |
| `playback_state` | 同步进度、暂停、倍速和媒体标识 |
| `media_response` | 返回是否接受切换到好友的视频 |

## 7. 安全与稳定性

| 控制项 | 当前实现 |
| --- | --- |
| 传输安全 | 公网信令使用 HTTPS/WSS；WebRTC DataChannel 使用 DTLS 加密 |
| 服务暴露 | Node 仅监听 `127.0.0.1:8787`，公网只开放 Nginx 80/443 |
| 消息大小 | WebSocket 单消息最大 64 KiB |
| 单 IP 连接 | Node 默认 10 个，Nginx 同时限制为 10 个 |
| 消息频率 | 单连接每 10 秒最多 120 条 |
| 房间操作 | 单连接每分钟最多 10 次 |
| 房间容量 | 强制最多 2 人 |
| 信令校验 | payload 只能包含一个 `description` 或 `candidate` 字段 |
| 死连接清理 | 服务端每 30 秒 WebSocket Ping/Pong，失活连接被终止 |
| TURN 认证 | HMAC 临时凭据，默认有效期 1 小时 |
| 跳转安全 | HTTPS + Bilibili 域名 + 视频路径白名单 |
| 隐私边界 | 播放状态仅在 P2P 通道传输，不进入信令服务器 |

## 8. 测试体系

项目使用 Node.js 内置 `node:test`，当前 20 项测试覆盖：

- 邀请码字符集与格式。
- SDP/ICE 信令载荷白名单。
- TURN 临时凭据 HMAC 生成。
- 创建房间时下发 TURN 配置。
- 双人创建、加入和信令转发。
- 第三人加入拒绝。
- 一人离开后房间保留与重新加入。
- 单 IP 并发连接限制。
- 房间操作频率限制。
- 健康检查与 Prometheus 指标。
- 播放同步的延迟补偿、序列号和倍速边界。
- WebSocket 重连退避策略。

## 9. 当前架构边界

- RoomRegistry 是进程内存状态，当前适合单实例部署；水平扩容需要 Redis 房间状态与 Pub/Sub 信令路由。
- 邀请码是临时房间凭证，没有用户账号体系；适合双人轻量场景，不适合公开大型房间。
- 播放同步依赖 Bilibili 页面 DOM，播放器结构变化时需要更新选择器。
- TURN 会消耗服务器带宽，但只有无法直连的用户才会进入中继路径。
- 域名 `signalwatchtogether.xyz` 已完成架构配置，正式公网可用性仍取决于 ICP 审核和云厂商域名放行。

## 10. 可演进方向

- 引入 Redis，实现信令服务多实例部署和房间状态共享。
- 为房间增加一次性会话令牌、邀请码失败退避和服务端审计指标。
- 增加 WebRTC 连接质量、同步偏差和 TURN 命中率等客户端可观测指标。
- 使用 Playwright 建立两个浏览器上下文的扩展端到端测试。
- 抽象站点适配层，扩展到其他 HTML5 视频网站。

## 11. 简历描述

**项目名称：** 哔哩一起看 - Bilibili 双人 P2P 同步播放浏览器扩展  
**技术栈：** JavaScript、Chrome Extension Manifest V3、WebRTC、WebSocket、Node.js、Nginx、coturn、systemd、Linux

**项目描述：**

设计并实现一款 Bilibili 双人同步播放扩展，通过邀请码完成房间匹配，使用 WebRTC DataChannel 直连同步播放、暂停、进度、倍速和视频切换状态，Node.js 服务仅承担 WebRTC 信令转发，并通过 coturn 兼容严格 NAT 网络。

**核心工作：**

- 设计信令控制面与 P2P 数据面分离架构，使播放状态不经过业务服务器，降低服务器带宽占用并缩小隐私数据边界。
- 实现基于时间戳、消息序列号和 450 ms 阈值的同步算法，结合事件实时同步与 3 秒周期校准，处理网络延迟、乱序和事件回环。
- 基于 Manifest V3 Service Worker 保持跨页面信令会话，实现视频不一致检测、用户确认跳转及页面重载后的房间恢复。
- 部署 Nginx + WSS + systemd + coturn 生产链路，采用 HMAC 短期 TURN 凭据、连接/消息/房间限流、载荷白名单和健康检查提升安全性与可运维性。
- 使用 `node:test` 编写 20 项自动化测试，覆盖双人房间生命周期、信令转发、第三人限制、TURN 凭据、防滥用策略、同步算法和重连策略。

## 12. 面试时的一句话说明

这是一个服务器辅助建连、浏览器之间直接同步的双人观影系统：WSS 只负责交换 WebRTC 连接信息，真正的播放状态通过加密 DataChannel P2P 传输，无法直连时再由 TURN 兜底。
