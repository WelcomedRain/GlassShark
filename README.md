<div align="center">

# GlassShark

**Real-time Windows 11 network traffic monitor, per-application bandwidth visualizer, LAN topology mapper, host firewall, and privacy-first AI threat analyst.**

[![Latest Release](https://img.shields.io/github/v/release/WelcomedRain/GlassShark?style=flat-square&color=0ea5e9)](https://github.com/WelcomedRain/GlassShark/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-10b981.svg?style=flat-square)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%2011%20(x64)-334155.svg?style=flat-square)](https://github.com/WelcomedRain/GlassShark/releases/latest)

[Download Latest Release](https://github.com/WelcomedRain/GlassShark/releases/latest) · [Windows Install Guide](WINDOWS_INSTALL.md) · [Report a Bug](https://github.com/WelcomedRain/GlassShark/issues) · [Security Policy](SECURITY.md)

</div>

---

![GlassShark Real-Time Traffic Monitor](docs/screenshots/graph.png)

## Why GlassShark?

Modern Windows systems constantly open dozens of background connections—updaters, cloud sync services, browsers, telemetry agents, and smart-home LAN devices. **GlassShark** gives you clean, instant visibility into what your PC and local network are talking to, with one-click Windows Firewall control and zero cloud telemetry.

---

## Key Features

### Live Traffic Graph & Per-App Bandwidth
* Smooth, continuous real-time inbound/outbound throughput ribbons (`5m`, `15m`, `1h`, `24h`) with per-application stacked breakdown.
* Inline security alert markers plotted directly on the traffic timeline so you can correlate traffic spikes with suspicious events.
* Filter active processes, inspect remote hosts/ports/countries, and block or trust any executable in one click.

### Hybrid Local Network Topology & Optional eero Mesh Sync
![GlassShark Local Network Topology](docs/screenshots/topology.png)
* Visualizes your gateway, mesh nodes, and connected Ethernet/Wi-Fi devices with clean hub-to-device paths and live throughput indicators.
* **Optional eero Mesh integration:** Sync your eero gateway and mesh nodes (credentials encrypted locally with Windows DPAPI) to see exactly which node and Wi-Fi band each device connects through.
* Built-in LAN & subnet scanner with custom device naming, trust posture, and quick isolation.

### Sequential Single-Stream → Multi-Stream Speed Test
![GlassShark Internet Speed Test](docs/screenshots/speed-test.png)
* One-click **Start Test** runs **Ping → Single-Stream (1 connection) → Multi-Stream (parallel saturation)** automatically via Cloudflare Global Edge.
* Docks your Single-Stream result cleanly into the upper-left corner while Multi-Stream completes on the main dial—revealing per-connection throttling, bufferbloat grade, and a full-width **Throughput Stability Curve**.
* Persistent Speed Test History with visual run comparison and CSV export.

### Privacy-First AI Threat Analyst (Optional, Bring Your Own Key or 100% Offline)
![GlassShark Security Alerts with AI Threat Analyst](docs/screenshots/alerts-ai.png)
* Off by default (`AI: Off` / `AI: Ready` standby indicator)—nothing is ever sent automatically or in the background.
* Supports **Google Gemini**, **OpenAI**, **Anthropic Claude**, and **Local Ollama** (100% offline on your PC).
* Click **Analyze** on any Traffic Warning, New LAN Device alert, or live Threat Popup to get a plain-English verdict, red-flag breakdown, recommended next steps, and inline follow-up questions. Reviewed alerts collapse cleanly behind a single **Review** toggle.
* **Built-in privacy guardrails:** Redacts incidental IPv4/IPv6 addresses, Windows username paths, and device MAC suffixes (sending only the 3-byte hardware vendor OUI like `EC:30:DD`), never sends packet payloads, and lets you inspect the exact redacted JSON sent to the AI.

### Visual Bandwidth Usage & Host Firewall
![GlassShark Usage Breakdown](docs/screenshots/usage.png)
* Interactive donut + table breakdown across **Applications**, **Connection Types**, **Traffic Types**, **Remote Hosts**, **Categories**, and **Countries**, with CSV export.
* Real **Windows Defender Firewall** integration (block/unblock executables, custom IP/port/domain rules, Ask-to-Connect mode, and one-click dual-stack **IPv4 + IPv6 Pause Internet** lockdown).

### World Connection Map
![GlassShark World Connection Map](docs/screenshots/world-map.png)
* Interactive geographic map plotting active outbound and inbound endpoints by country and ASN, with instant flagging and one-click host, app, or IP blocking.

### Live Stream & DNS Inspector
![GlassShark Live Packet Stream and Protocol Dissector](docs/screenshots/inspect.png)
* Real-time packet stream, protocol dissector, and DNS query log showing protocols (HTTPS, TLS, WebRTC, DNS, SSH, raw TCP), ports, encryption status, and filterable display expressions.

### Hardware Resources
![GlassShark Hardware Resources Monitor](docs/screenshots/hardware.png)
* Live CPU utilization and per-core breakdown, memory pressure, GPU/VRAM, NVMe storage I/O, and network adapter telemetry—plus per-process resource and network correlation.

### Adaptive Desktop Window Modes & Layouts
![GlassShark Focus Mode](docs/screenshots/focus-mode.png)
* **Three Density Modes (`Expanded`, `Focus`, `Compact`):**
  * **Expanded:** Full multi-panel workstation dashboard.
  * **Focus:** Streamlined compact monitor for keeping an eye on live throughput and threats while working in other apps.
  * **Compact:** Minimal floating traffic bar for at-a-glance In/Out speed and alert badges.
* **Smart Per-Mode Window Memory & Dynamic Scaling:** GlassShark remembers your exact window size and screen position separately for **Expanded** and **Focus** modes, snaps cleanly above the Windows 11 taskbar, dynamically scales charts and layouts as you resize, and minimizes quietly to the Windows system tray.
* **Themes, Shortcuts & Verified Updates:** Switch between **Arctic Glass** (default light), **Obsidian**, and **Midnight** themes across **Horizontal Glass**, **Command Rail**, and **Instrument** layouts—with a first-launch Desktop shortcut & Windows startup setup prompt, plus pre-configured GitHub updates verified with mandatory **SHA-256** checksums.

---

## Download & Install (Windows 11)

1. Go to the **[Latest Release](https://github.com/WelcomedRain/GlassShark/releases/latest)** page.
2. Download either:
   * **`GlassShark-Setup-*.exe`** (standard Windows installer), or
   * **`GlassShark-*-win-x64.zip`** (portable bundle—extract and run `GlassShark.exe`).
3. Verify checksums against `SHA256SUMS.txt` if desired.

> [!NOTE]
> **Windows SmartScreen Warning on Install (Expected for Open-Source Apps)**
> Because GlassShark is a free, community open-source app and is not signed with a paid Microsoft EV code-signing certificate, Windows will display a **"Windows protected your PC"** (SmartScreen) warning when you run the installer for the first time:
> 1. Click **More info** on the blue Windows SmartScreen dialog.
> 2. Click **Run anyway** to continue the installation.
> 3. *(Optional)* If your browser flags the `.exe` download as unrecognized, choose **Keep** (or download the portable `.zip` and verify its hash against `SHA256SUMS.txt`).
>
> You can also inspect every line of code and build the installer yourself from source below. See [WINDOWS_INSTALL.md](WINDOWS_INSTALL.md) for full details.

| Step 1 — Click **More info** | Step 2 — Click **Run anyway** |
| :---: | :---: |
| <img src="docs/screenshots/smartscreen-more-info.png" alt="Click More info on Windows SmartScreen" width="380" /> | <img src="docs/screenshots/smartscreen-run-anyway.png" alt="Click Run anyway on Windows SmartScreen" width="380" /> |

---

## Building from Source

### Prerequisites
* **Node.js 22+**
* **Windows 11** (for Electron desktop & Windows Firewall integration; the UI also runs in browser demo mode on any OS)

### Run Locally
```bash
git clone https://github.com/WelcomedRain/GlassShark.git
cd GlassShark
npm install --legacy-peer-deps
npm run dev
```
Open `http://localhost:3000` for browser demo mode, or launch the full Electron desktop app:
```bash
npm run build:electron
npm run electron:start
```

### Build Windows Installer
```bash
npm run dist:win
```

---

## Privacy & Security

* **100% local telemetry & zero startup calls:** GlassShark runs locally on your machine with no telemetry backend and no external font/CDN fetches on launch.
* **Fail-closed encrypted local storage:** Optional eero sync tokens and AI API keys are encrypted at rest with Windows DPAPI (`Electron safeStorage`) and are never written in plaintext—GlassShark refuses to store credentials if OS encryption is unavailable.
* **Fail-closed SHA-256 update verification:** Built-in GitHub updates strictly verify every downloaded release against `SHA256SUMS.txt` and discard unverified downloads.
* See [SECURITY.md](SECURITY.md) for vulnerability reporting and security architecture details.

---

## Contributing & License

Contributions, bug reports, and ideas are welcome—see [CONTRIBUTING.md](CONTRIBUTING.md) to get started.

GlassShark is released under the **[MIT License](LICENSE)**.
