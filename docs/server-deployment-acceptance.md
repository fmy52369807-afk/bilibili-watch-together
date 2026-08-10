# 信令服务器部署与线上验收

## 范围与拓扑

服务器只部署 Node.js 信令服务、Nginx、coturn 和 systemd 配置，不保存浏览器扩展源码。公网 HTTPS/WSS 由 Nginx 终止 TLS，再转发到仅监听 `127.0.0.1:8787` 的 Node.js 进程；coturn 提供直连失败时的 UDP/TCP 中继。

线上服务运行于 `/opt/watch-together-signaling`，使用无登录权限的专用 `watch-together` 用户。Node.js、Nginx、coturn 均为 active，验收结束时 systemd `NRestarts=0`，健康检查显示活跃房间数为 0。

## 实测环境与口径

- 时间：2026-08-10T13:16:10Z
- 系统：Ubuntu 24.04，Linux 6.8，2 vCPU，约 1.3 GiB 内存
- Node.js：v24.19.0
- 样本并发：1
- 路径：服务器本机通过公网域名访问 HTTPS/WSS，包含 TLS 和 Nginx

这些数据不是外部用户网络延迟，也不代表 WebRTC ICE、TURN、DataChannel 建立或播放器同步误差。

| 检查 | 样本 | P50 | P95 | 失败 |
| --- | ---: | ---: | ---: | ---: |
| HTTPS `/health` | 30 | 1.18 ms | 2.53 ms | 0 |
| WSS 握手 | 40 | 7.03 ms | 8.64 ms | 0 |
| `create_room` 响应 | 20 | 0.51 ms | 0.92 ms | 0 |
| `join_room` 响应 | 20 | 0.55 ms | 0.90 ms | 0 |
| 信令转发 RTT | 20 | 0.44 ms | 0.67 ms | 0 |

## 协议与边界验收

- 11 个同 IP 并发连接：10 个接收，1 个按配置拒绝。
- 10 秒内发送 121 条消息：第 121 条触发 WebSocket `1008`。
- 60 秒内执行 11 次房间操作：10 次接收，1 次拒绝。
- 65,537 字节 WebSocket 帧以 `1009` 关闭，修复后进程保持健康。
- 非法 JSON、JSON `null`、二进制消息、未知类型和非法信令载荷均被拒绝。
- 32 秒观察到服务端 ping，标准客户端自动返回 pong。
- TURN 临时凭据 HMAC 匹配，TTL 为 3,600 秒，未输出长期密钥。
- 公网 TURN UDP/TCP 各使用 1 个客户端发送 5 条消息，均 exit 0。

## 安全与版本边界

systemd 服务从 root 迁移到专用用户，并启用文件系统、设备、命名空间、内核和权限沙箱；`systemd-analyze security` 暴露评分由 `9.6 UNSAFE` 降至 `3.5 OK`。Node.js 只监听回环地址，敏感环境变量不进入仓库。

验收时线上 `package.json` 仍为 1.0.0，`/metrics` 返回 404；本地 1.1.0 已包含 Prometheus 指标、结构化日志和更完整测试。下一次服务端发布需仅同步 `server/`、运行依赖和部署配置，不得把 `extension/` 或任何环境文件复制到服务器。

历史任务中存在凭据暴露记录，相关凭据需立即轮换，并在公开发布前扫描工作树与 Git 历史。本文不包含任何真实密钥、Token、服务器 IP 或代理凭据。

## 已知限制

- 房间保存在单进程内存中，重启即失效，暂不支持 Redis 和水平扩容。
- 六位房间码是临时访问能力，不是用户身份认证。
- 当前未部署账号体系和 Origin 白名单。
- TURN 只能提高严格 NAT 下的连接成功率，不等于视频流经过业务服务器。
- 中国大陆公网可用性仍受域名备案、运营商策略和用户 NAT 类型影响。
