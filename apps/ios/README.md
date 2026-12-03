# Nexus iOS Application (iPhone 17 Pro Max)

**Status:** Planned (Phase 9)

Native **SwiftUI** application targeting iOS 18+ and tuned for iPhone 17 Pro Max.

- Connects to the central Nexus VPS backend over HTTPS, WebSockets, and SSE.
- Uses iOS Keychain for token storage and optional biometric lock.
- Notification architecture prioritizes self-hosted `ntfy` and standard Web Push (VAPID) for reliable remote alerts without requiring a paid Apple Developer account, while preserving `APNs` compatibility (`APNS_ENABLED=false`) for future enrollment.
- Does not rely on iOS Background Fetch for immediate or guaranteed notifications.
