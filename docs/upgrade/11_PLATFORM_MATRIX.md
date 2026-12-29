# UPG-11 — Cross-Platform & Responsive Verification Matrix

- **Audit Host Environment:** Windows 11 x64 (`win32`), Node.js `v24.16.0`, Python Playwright.
- **Locally Installed Targets Detected:** Google Chrome (`chrome.exe`), Microsoft Edge (`msedge.exe`). Not installed / unavailable on this Windows host: Mozilla Firefox, Apple Safari/macOS/Xcode, Android SDK `adb` / Android Emulator, physical Android/iOS hardware.

---

## 1. Browser & Device Compatibility Matrix

| Platform / Target | Status | Viewport / Density Coverage | Real Evidence / Blocker Reason |
| --- | --- | --- | --- |
| **Google Chrome (Desktop & Emulated Mobile/Tablet Web)** | **PASS** | `375×812 @2x` (touch), `768×1024 @2x` (touch), `1440×900 @1x` (keyboard) | Executed `python backend/scripts/verify-responsive-web.py` against freshly built `mobile/dist`: **15 / 15 viewport × route checks PASS** (`/`, `/auth/sign-in`, `/auth/create-account`, `/live-demo`, `/profile/privacy-policy`) with HTTP `200`, **`0` horizontal overflow** (`scrollWidth === innerWidth`), **`0` uncaught JS page errors**, and verified keyboard `Tab` focus into `<INPUT>`. Live 2-peer WebRTC audio & video DTLS-SRTP media also verified in Chrome (`UPG-09`). |
| **Microsoft Edge (Chromium, Windows)** | **BLOCKED (Sandbox Pipe)** | Installed (`msedge.exe`), headless launch blocked in AppContainer sandbox | `msedge.exe` exited during headless launch with Windows Crashpad `TransactNamedPipe (0x6D)` inside the AppContainer sandbox. Requires interactive host run outside AppContainer for full sign-off. |
| **Mozilla Firefox** | **BLOCKED** | Not installed on host machine | `firefox.exe` not present on this Windows environment; cross-browser Firefox verification requires installing Firefox or running CI Playwright Firefox matrix. |
| **Apple Safari (macOS / iOS WebKit)** | **BLOCKED** | Unavailable on Windows host | Safari/WebKit requires macOS or iOS hardware (or WebKit CI runner). |
| **Android Emulator** | **BLOCKED** | Unavailable (`adb` / `emulator` not installed) | Android SDK & AVD emulator are not installed on this host. |
| **Physical Android Device** | **BLOCKED** | Unavailable | No physical Android device attached; Expo native push (FCM) and `react-native-webrtc` dev-build calls remain disabled/blocked on Android until tested on physical hardware. |
| **iOS Simulator** | **BLOCKED** | Unavailable on Windows host | Requires macOS + Xcode. |
| **Physical iOS Device** | **BLOCKED** | Unavailable | No physical iOS device attached; APNs push, VoiceOver, and CallKit/WebRTC dev-build calls remain disabled/blocked on iOS until tested on physical hardware. |

---

## 2. Chrome Multi-Viewport Responsive Measurements (`verify-responsive-web.py`)

| Viewport Profile | Route | HTTP Status | `scrollWidth` / `innerWidth` | Overflow | Focusable Controls | Uncaught JS Errors |
| --- | --- | ---: | :---: | :---: | ---: | ---: |
| `mobile-375x812` (`@2x`, touch) | `/` | `200` | `375 / 375` | No | `1` | `0` |
| `mobile-375x812` (`@2x`, touch) | `/auth/sign-in` | `200` | `375 / 375` | No | `8` | `0` |
| `mobile-375x812` (`@2x`, touch) | `/auth/create-account` | `200` | `375 / 375` | No | `11` | `0` |
| `mobile-375x812` (`@2x`, touch) | `/live-demo` | `200` | `375 / 375` | No | `2` | `0` |
| `mobile-375x812` (`@2x`, touch) | `/profile/privacy-policy` | `200` | `375 / 375` | No | `1` | `0` |
| `tablet-768x1024` (`@2x`, touch) | All 5 routes | `200` | `768 / 768` | No | `1`–`11` | `0` |
| `desktop-1440x900` (`@1x`, keyboard) | All 5 routes | `200` | `1440 / 1440` | No | `1`–`11` | `0` |
