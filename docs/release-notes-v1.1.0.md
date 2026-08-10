# 哔哩一起看 v1.1.0

这是首个按公开作品集标准整理的版本，发布物为 Chromium Manifest V3 扩展 ZIP。

## 主要变化

- 支持播放、暂停、进度、倍速以及当前视频/分 P 的双人 P2P 同步。
- 信令断开后使用带抖动的指数退避重连；P2P 失败时由房主发起 ICE Restart。
- 好友切换视频时先由用户确认，再安全跳转并恢复房间。
- 加入临时 TURN 凭据、连接/消息/房间限流、64 KiB 载荷上限和 Ping/Pong 清理。
- 提供 `/health`、Prometheus `/metrics`、JSON 事件日志、systemd/Nginx/coturn 部署模板。
- 自动化测试覆盖房间生命周期、信令、限流、同步算法和重连策略。
- 提供可复现的本地控制面基准，报告 P50/P95、样本数、失败数和运行环境。

## 安装

1. 下载 `bilibili-watch-together-v1.1.0.zip` 并解压。
2. 在 Chrome 或 Edge 的扩展管理页启用开发者模式。
3. 选择“加载已解压的扩展程序”，指向解压目录。
4. 打开 Bilibili 播放页，通过页面右上角面板创建或加入房间。

## 校验

发布 ZIP 的 SHA-256：

```text
ad8288da40e26460de9db814b91af0ea0147a6dc90cb09150f4d1b25605c5cf5
```

## 已知限制

- 仅支持双人房间，房间状态保存在单个 Node.js 进程内存中。
- 当前是开发者模式安装包，尚未发布到 Chrome Web Store 或 Edge Add-ons。
- 播放器适配依赖 Bilibili DOM，站点结构变化后可能需要更新选择器。
- 公网可用性受域名备案、TLS、云安全组和用户 NAT 类型影响。
- 基准结果只覆盖本机环回信令控制面，不代表公网、ICE/TURN 或播放同步延迟。
