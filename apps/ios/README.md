# Nexus iOS Application (iPhone 17 Pro Max)

**Status:** Phase 9 Native SwiftUI App Ready (Sideloadly + Free Apple ID Compatible)

Native SwiftUI application targeting iOS 18+ (`xyz.xtor.nexus`) with:
- Keychain credential storage (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`) + single-flight rotating refresh tokens
- Optional Face ID / passcode lock on launch (`LocalAuthentication`)
- 5-tab mobile command center: **Overview**, **Inbox**, **Packages**, **Monitoring** (Windows PC + XCC Fleet with Swift Charts), and **Console** (Notifications, Registered Devices, Agent Pairing Codes, Security)
- Zero paid Apple Developer entitlements (no `aps-environment`, App Groups, or Associated Domains), so Sideloadly free Apple ID signing succeeds cleanly

## Build `.ipa` Without a Mac

The GitHub Actions workflow `.github/workflows/ios-ipa.yml` builds an unsigned `Nexus.ipa` on `macos-latest` using XcodeGen and `xcodebuild` and uploads it as a downloadable workflow artifact (`Nexus.ipa`).

## Install via Sideloadly (Windows)

1. Download `Nexus.ipa` from the latest GitHub Actions run (`Nexus iOS IPA`).
2. Connect your iPhone 17 Pro Max to your Windows PC over USB (unlock iPhone and tap **Trust**).
3. Open **Sideloadly**, drag `Nexus.ipa` into the IPA slot, enter your Apple ID, and click **Start**.
4. Once installed, open **Settings -> General -> VPN & Device Management** on your iPhone and trust your Apple ID developer profile.
5. Open **Nexus**, verify the server URL (`https://nexus.3-141-103-132.sslip.io`), and sign in (or initialize owner account on **First-Time Setup**).
6. Note: Apps signed with a free Apple ID expire every 7 days and are refreshed via Sideloadly (or AltStore/SideStore) without losing Keychain data if re-signed with the same Apple ID.
