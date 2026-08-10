# Changelog

All notable changes to this project are documented here.

## [1.1.0] - 2026-08-10

### Added

- Manifest V3 background-session recovery across Bilibili page navigation.
- Exponential WebSocket reconnect with jitter and host-driven ICE Restart.
- Confirmation flow before following a peer to another video or part.
- Prometheus metrics, structured server logs and temporary HMAC TURN credentials.
- Reproducible extension packaging with SHA-256 metadata and GitHub Actions CI.
- Local signaling benchmark with environment, sample counts, failure counts and latency percentiles.

### Changed

- Split synchronization and reconnect policies into testable shared modules.
- Keep a room available when one peer disconnects so the second peer can rejoin.

### Security

- Limit WebSocket payloads to 64 KiB.
- Add per-IP connection limits plus message and room-operation rate limits.
- Restrict automatic navigation to HTTPS Bilibili playback paths.
- Keep `/metrics` private at the Nginx layer and avoid logging room codes or client IPs.

## [1.0.0] - 2026-08-07

- Initial two-person room, WebRTC DataChannel playback synchronization and Node.js signaling service.
