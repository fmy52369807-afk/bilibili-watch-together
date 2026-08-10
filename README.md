# 哔哩一起看

一个面向 Chromium 浏览器的 Bilibili 双人同步播放扩展。用户通过 6 位邀请码加入房间，播放、暂停、跳转和倍速状态通过 WebRTC DataChannel 在两端直接同步；服务器只负责房间匹配和 WebRTC 信令转发。

## 功能

- 创建或加入双人邀请码房间
- P2P 同步播放、暂停、进度跳转和倍速
- 播放中每 3 秒校准一次进度，偏差超过 450 毫秒时修正
- 检测双方是否位于同一个 Bilibili 视频或分 P
- 检测到好友切换视频时先征求确认，确认后自动跳转并恢复 P2P 连接
- 好友离开后保留房间，可等待重新加入
- 信令异常时按指数退避自动重连，P2P 失败时由房主自动尝试 ICE Restart
- 信令服务健康检查、消息限速、房间操作限速和单 IP 并发限制
- `/metrics` 提供 Prometheus 格式的运行指标，便于部署监控

## 架构速览

```mermaid
flowchart LR
    A["浏览器 A<br/>Bilibili + MV3"] <-->|"WebRTC DataChannel<br/>播放状态"| B["浏览器 B<br/>Bilibili + MV3"]
    A -->|"WSS / SDP / ICE"| S["Nginx + Node.js<br/>信令控制面"]
    B -->|"WSS / SDP / ICE"| S
    A -.->|"直连失败时"| T["coturn TURN 中继"]
    B -.->|"直连失败时"| T
```

服务器只匹配房间并转发 WebRTC 建连信息；视频文件和播放状态不经过 Node.js。完整模块边界、时序和演进方向见 [`docs/architecture.md`](docs/architecture.md)，线上部署与实测边界见 [`docs/server-deployment-acceptance.md`](docs/server-deployment-acceptance.md)。

## 演示

演示页是一个不连接 Bilibili 账号的匿名播放器夹具，用于检查面板布局和“创建房间”状态：

```bash
npx serve demo
```

打开 `http://localhost:3000/fixture.html?state=room` 后即可看到面板。页面只包含虚拟视频和固定匿名演示码，不会读取账号、历史记录或真实房间。

![匿名创建房间演示](docs/demo/anonymous-room.jpg)

## 本地运行

需要 Node.js 20 或更高版本。

```bash
npm install
npm start
```

默认信令地址为 `wss://signalwatchtogether.xyz`，健康检查地址为 `https://signalwatchtogether.xyz/health`。

在 Chrome 或 Edge 中打开扩展管理页，启用“开发者模式”，选择“加载已解压的扩展程序”，然后选择项目中的 `extension` 目录。打开任意 Bilibili 播放页，页面右上角会出现“哔哩一起看”面板。

如果需要连接本地开发服务，可在面板中填写 `ws://localhost:8787`。生产环境必须通过下面的 HTTPS 反向代理提供 `wss://` 地址。

## 公网部署

生产环境通过 Nginx 将 HTTPS 和 WSS 流量转发到仅监听本机的信令服务。项目中的完整 HTTP 引导配置位于 `server/nginx.signalwatchtogether.conf`，核心代理配置如下：

```nginx
location / {
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_read_timeout 75s;
}
```

安装 Nginx 配置并确认域名解析与公网 80/443 入站规则后，使用 Certbot 部署证书：

```bash
certbot --nginx -d signalwatchtogether.xyz
```

扩展面板中的信令服务器填写 `wss://signalwatchtogether.xyz`。服务器端可通过环境变量修改监听地址：

```bash
HOST=127.0.0.1 PORT=8787 npm start
```

生产环境无需向公网开放 8787 端口；只开放 80/443，由 Nginx 访问本机的 8787。

将 `deploy/nginx-watch-together-limits.conf` 安装到 Nginx 的 `conf.d` 目录，并在站点的代理 `location` 中启用 `limit_conn watch_together_per_ip 10;`，即可限制每个公网 IP 最多 10 个并发连接。Node 服务还会限制单连接消息和房间操作频率；通过 Nginx 部署时应设置 `TRUST_PROXY=1`，以读取代理传入的真实客户端 IP。

服务器上的 systemd 单元模板位于 `deploy/watch-together-signaling.service`。安装后使用 `systemctl enable --now watch-together-signaling.service`，确保服务器重启后自动恢复。

如果严格 NAT 环境下 P2P 无法建立，可部署 coturn。使用 `deploy/turnserver.conf`，先将 `PUBLIC_IP_PLACEHOLDER`、`PRIVATE_IP_PLACEHOLDER` 和 `TURN_SECRET_PLACEHOLDER` 替换为实际部署值，并把同一个 TURN 密钥设置到 `/etc/watch-together-signaling.env` 的 `TURN_SECRET`。服务端会在创建或加入房间时下发 1 小时有效的临时凭据，插件会自动把它加入 WebRTC ICE 配置；没有设置该变量时仍只使用公开 STUN。安全组需要允许 UDP/TCP `3478` 和 UDP `49160-49200`。仓库模板不包含真实服务器地址或长期密钥。

## 测试

```bash
npm test
```

测试覆盖邀请码格式、信令载荷校验、TURN 凭据、双人房间生命周期、限流、同步算法、重连退避和运行指标。

提交前执行完整检查：

```bash
npm run verify
```

`npm run verify` 当前包含 20 项 Node.js 内置测试：房间生命周期、SDP/ICE 白名单、TURN HMAC、第三人拒绝、断开重入、连接/消息/房间限流、64 KiB 载荷上限、非法 JSON 根值、健康指标、播放漂移校准和重连退避。

## 可复现基准

运行：

```bash
npm run benchmark
```

脚本会启动同一份信令服务并在 `docs/benchmark-results.json` 写入环境、样本数、失败数、RSS 变化和 P50/P95。2026-08-10 在 Windows 11、Node.js v24.15.0、20 逻辑核 i9-12900H 的本机环回结果如下：

| 场景 | 样本 | 失败 | P50 | P95 |
| --- | ---: | ---: | ---: | ---: |
| `GET /health` | 500 | 0 | 0.331 ms | 0.786 ms |
| 双 WebSocket 建连 + 创建/加入房间 | 100 | 0 | 1.240 ms | 2.005 ms |
| 单条 SDP 信令转发往返 | 500 | 0 | 0.040 ms | 0.088 ms |

这些数字只衡量本机信令控制面，不包含公网链路、浏览器 ICE、TURN 中继、WebRTC DataChannel 建立或 Bilibili 播放器同步。不要把它们表述为端到端观影延迟。

生成可加载到 Chrome/Edge 的发布包：

```bash
npm run build
```

产物位于 `dist/`，其中包含扩展 ZIP、构建版本和 SHA-256 校验信息。GitHub Actions 会在每次 push 或 Pull Request 时自动执行检查、测试和打包，并上传 ZIP artifact。

生产服务的健康检查返回运行时长、活跃连接数和房间数：

```text
GET /health
GET /metrics
```

`/metrics` 默认只允许 Nginx 所在服务器本机访问，避免将运行指标直接暴露到公网。

## 发布与安全

- 版本变更记录在 [`CHANGELOG.md`](CHANGELOG.md)，v1.1.0 发布说明在 [`docs/release-notes-v1.1.0.md`](docs/release-notes-v1.1.0.md)。
- `npm run build` 会生成扩展 ZIP 和 `dist/build-info.json`，其中包含 SHA-256；CI 会在 Node.js 20 上重复执行检查、测试和打包。
- TURN 长期密钥只放在服务器的 `/etc/watch-together-signaling.env`，仓库仅保留占位符。发布前请对工作树和 Git 历史执行密钥扫描，并轮换曾经在聊天、日志或终端中出现过的凭据。
- 当前没有账号体系和房间持久化；邀请码是临时访问凭证，适合双人轻量使用。生产水平扩展需要 Redis 房间注册表、Pub/Sub 信令路由和一次性房间令牌。

## 隐私边界

信令服务器能看到临时房间码和 WebRTC 连接信息，但看不到视频播放状态。播放状态只通过已经建立的 P2P DataChannel 传输。扩展不会读取账户凭据、弹幕或观看历史。
