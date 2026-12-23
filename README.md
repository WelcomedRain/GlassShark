<div align="center">

# GlassShark

**Real-time Windows network monitor and Defender Firewall front-end — see, understand and control everything your PC talks to. GlassShark shows you what's connecting, what it's for, and what breaks if you shut it off. No account, no API key.**

[![Latest Release](https://img.shields.io/github/v/release/WelcomedRain/GlassShark?style=flat-square&color=0ea5e9)](https://github.com/WelcomedRain/GlassShark/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-10b981.svg?style=flat-square)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%2011%20(x64)-334155.svg?style=flat-square)](https://github.com/WelcomedRain/GlassShark/releases/latest)

[Download Latest Release](https://github.com/WelcomedRain/GlassShark/releases/latest) · [Windows Install Guide](WINDOWS_INSTALL.md) · [Report a Bug](https://github.com/WelcomedRain/GlassShark/issues) · [Security Policy](SECURITY.md)

</div>

---

![GlassShark Real-Time Traffic Monitor](docs/screenshots/graph.png)

> *Note: Feature screenshots in this README are captured in GlassShark's built-in interactive demo mode with sample hosts, LAN devices, and simulated alerts so no personal network data is exposed.*

## Why GlassShark?

Modern Windows systems constantly open dozens of background connections from updaters, cloud sync services, browsers, telemetry agents, and smart-home LAN devices. Seeing that list is the easy part, and it's where most tools stop. The question that actually matters comes next: this process is sending data somewhere I don't recognize... is it dangerous, and what happens if I stop it?

That's the question GlassShark is built around. For every application it shows what the connection is for, what breaks if you block it, and what you're accepting if you allow it. All of it in plain language, computed locally, with no API key and no account. The answer isn't always definitive, and it doesn't pretend to be. But it should be enough to decide.

And GlassShark isn't only for threat response. Blocking something safe is just as legitimate a reason to use it. Telemetry you'd rather not send, an updater you don't want running on a metered connection, a sync client you'd rather keep off the Internet while you work. GlassShark writes real Windows Defender Firewall rules for any of it, tells you the cost before you commit, and keeps everything that has permission and everything that doesn't, in one list.

<p align="center">
  <img src="docs/screenshots/app-inspector-impact.png" alt="GlassShark Process Inspector showing blocking impact for Dropbox.exe" width="460" />
</p>

---

## Key Features

### Live Traffic Graph & Per-App Bandwidth
* Smooth, continuous real-time inbound/outbound throughput ribbons (`5m`, `15m`, `1h`, `24h`) backed by tiered 24-hour real history retention and per-application stacked breakdown.
* **Per-app bytes are measured, not estimated.** Run as Administrator and a bundled helper subscribes to Windows' own `Microsoft-Windows-Kernel-Network` provider, reporting the bytes each process actually sent and received. As a standard user GlassShark says so on screen and falls back to apportioning machine totals by open socket share. No kernel driver is installed either way.
* One-click **`Mbps` | `MB/s`** unit toggle (defaulting to `Mbps` to match Windows Task Manager and ISP speeds) with responsive power-curve Y-axis scaling and a draggable **Inbound Throughput** row height in Focus and Dashboard modes.
* Inline security alert markers plotted directly on the traffic timeline so you can correlate traffic spikes with suspicious events.
* Filter active processes, inspect remote hosts/ports/cities, and block or trust any executable in one click.

### Hybrid Local Network Topology & Optional eero Mesh Sync
![GlassShark Local Network Topology](docs/screenshots/topology.png)
* Visualizes your gateway, mesh nodes, and connected Ethernet/Wi-Fi devices with clean hub-to-device paths and live throughput indicators.
* **Optional eero Mesh integration:** Sync your eero gateway and mesh nodes (credentials encrypted locally with Windows DPAPI) to see exactly which node and Wi-Fi band each device connects through.
* Built-in LAN & subnet scanner with custom device naming, trust posture, and quick isolation.

### Performance Diagnostic: Recorded History + Speed Test
![GlassShark Internet Speed Test](docs/screenshots/speed-test.png)
* **A timeline of how this machine has actually behaved.** One large chart puts CPU, memory, GPU and the busiest disk on one percentage scale that fits itself to what happened, with network, disk throughput and temperature beneath it on the same clock, from an hour back to thirty days. Network and disk open on this machine's ordinary range; a backup or a speed test runs off the top with its peak noted, and one click zooms out to show all of it. Point anywhere to read everything at that moment, click to pin the crosshair, or drag to measure, zoom into, or export just that stretch to CSV. The alignment is usually the answer: throughput dropping at the moment the disk pegged says something neither line says alone.
* **Disk Load is the busiest disk, not the average.** Windows' own total averages every drive together, so one drive flat out among six reads as about 17%. GlassShark works each drive out separately and records the highest.
* Up to six hours is drawn from 10-second samples; longer views use the per-minute history and carry the **peak** within each minute as well as the average, so a brief spike is drawn at its true height even in a month-long view.
* **It reports, it does not diagnose.** GlassShark never measured "slow", so it will not name a culprit. Hours when it was closed or snoozed, or the PC was asleep, are hatched rather than drawn as a flat line, and a reading your machine does not report — GPU load with no NVIDIA card, CPU temperature without LibreHardwareMonitor — is left blank with a note saying why, never a convincing zero.
* One-click **Start Test** runs **Ping → Single-Stream (1 connection) → Multi-Stream (parallel saturation)** automatically via Cloudflare Global Edge.
* Keeps your Single-Stream result in view while Multi-Stream completes on the main dial—revealing per-connection throttling, bufferbloat grade, and a **Throughput Stability Curve**.
* The last result stays on the dial until you run another, and shows beside the new one for comparison.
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
* Real **Windows Defender Firewall** integration (block/unblock executables with neutral blocking-impact guidance, custom IP/port/domain rules, two-tier **Notify on new app** Windows desktop toasts, and one-click dual-stack **IPv4 + IPv6 Pause Internet** lockdown).

### World Connection Map & VPN Detection
![GlassShark World Connection Map](docs/screenshots/world-map.png)
* Interactive city-level geographic map plotting live remote streams across the globe using cached HTTPS GeoIP (with a 1-click **`GeoIP: On / Off`** privacy toggle on the map toolbar).
* **Local & remote VPN awareness:** Automatically detects active Windows VPN tunnels (WireGuard, NordVPN, Mullvad, Proton VPN, Tailscale, Cloudflare WARP, OpenVPN, Cisco AnyConnect, etc.) with a live **`VPN`** toolbar indicator and highlights VPN endpoints in violet.
* Instant flagging and one-click host, app, or IP blocking, plus a full-screen map view.

### Live Stream & DNS Inspector
![GlassShark Live Packet Stream and Protocol Dissector](docs/screenshots/inspect.png)
* Real-time packet stream, protocol dissector, and DNS query log showing protocols (HTTPS, TLS, WebRTC, DNS, SSH, raw TCP), ports, encryption status, and filterable display expressions.

### Hardware Resources & Radial Gauge HUD
![GlassShark Hardware Resources Monitor](docs/screenshots/hardware.png)
* Live CPU utilization and per-core breakdown, memory pressure, multi-drive local storage capacity (`C:\`, `D:\`, etc.), and network adapter telemetry—plus per-process resource and network correlation.
* **GPU load, temperature, power draw, clocks and VRAM** are read from `nvidia-smi` wherever an NVIDIA driver is installed. On other hardware the GPU tab and gauge are hidden rather than shown empty.
* **CPU, chipset, VRM and drive temperatures** appear when [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor) is running with its web server enabled—GlassShark reads it over loopback and attributes it on the page. Without it those rows are simply absent: Windows exposes no CPU temperature an unprivileged program can read, and GlassShark shows nothing it cannot measure.
* Includes a dedicated **Hardware Focus HUD** featuring open 270° radial load arcs for CPU, GPU/VRAM, and RAM alongside a live dual-series Network sparkline and compact Top Processes table:

<p align="center">
  <img src="docs/screenshots/hardware-focus.png" alt="GlassShark Hardware Focus HUD" width="600" />
</p>

### Adaptive Window Modes, Multi-Page Focus & Custom Dashboards
![GlassShark Custom Snapping Dashboard](docs/screenshots/dashboard.png)
* **Four View Modes (`Normal`, `Focus`, `Dashboard`, `Compact`):**
  * **Normal:** Full multi-page workstation view with every detail table and inspector.
  * **Focus:** Six dedicated compact visual widgets—**Graph, Map, Devices, Speed, Usage, and Hardware**—each remembering its own independent window size and monitor position. Click **`All`** on the Focus bar to open all 6 Focus boxes on your desktop at once (sharing a single background telemetry poll) so you can keep and position whichever widgets you want.
  * **Dashboard:** Create **multiple named custom dashboards** combining any subset of the 6 Focus widgets with a detached, draggable navigation bar. Features magnetic edge-to-edge snapping with alignment guides, **`Fit Window`** zero-margin perimeter snapping, **`Locked (Unit)`** proportional outer-window scaling, and per-dashboard remembered window bounds.
  * **Compact:** Minimal floating traffic bar for at-a-glance In/Out speed and alert badges.
* **Persistent System Tray & Taskbar Alert Badges:** Unread security alert badges persist on **both** the Windows taskbar icon and directly on the **System Tray icon** while minimized until you review or clear them.
* **Says where every number comes from:** each page carries a one-line legend naming its source — adapter counters, Event Tracing for Windows, the ARP table, `nvidia-smi` — and **Settings → How GlassShark measures** expands that into what each page measures, where it comes from, how often, and what it *cannot* tell you.
* **Decision memos:** record why you allowed or blocked an application, kept with that program and shown next to it on the Firewall page, so a choice you made months ago still explains itself.
* **Themes, Shortcuts & Verified Updates:** Switch between **Arctic Glass** (default light), **Obsidian**, and **Midnight** themes across **Horizontal Glass**, **Command Rail**, and **Instrument** layouts—with a first-launch Desktop shortcut & Windows startup setup prompt, plus pre-configured GitHub updates verified with mandatory **SHA-256** checksums.

![GlassShark Focus Mode](docs/screenshots/focus-mode.png)

---

## Download & Install (Windows 11)

1. Go to the **[Latest Release](https://github.com/WelcomedRain/GlassShark/releases/latest)** page.
2. Download either:
   * **`GlassShark-Setup-*.exe`** (standard Windows installer), or
   * **`GlassShark-*-win-x64.zip`** (portable bundle—extract and run `GlassShark.exe`).
3. Verify checksums against `SHA256SUMS.txt` if desired.

> [!TIP]
> **Run as Administrator for measured per-app traffic.** GlassShark runs fine as a standard user, but measuring the exact bytes each application sends and receives requires an Event Tracing for Windows session, which Windows grants only to Administrators. Unelevated, GlassShark estimates per-app traffic from open socket share and labels it as an estimate on screen. Blocking applications in Windows Defender Firewall also requires Administrator.
>
> To have it start that way at sign-in, use **Start with Windows as Administrator** in Settings → Desktop Shortcut & Startup. It registers a Task Scheduler entry, which is the only way Windows will start an elevated app at logon without prompting you each time.

> [!TIP]
> **Reopening from a pinned taskbar icon.** Because GlassShark requests Administrator rights at every start, reopening it costs a Windows permission prompt. Closing the window therefore **minimizes it to the taskbar** rather than hiding it: the taskbar button stays, so clicking a pinned icon just reopens the window. If you would rather the button disappeared, switch to **When you close the window → Hide to the system tray** in Settings → Desktop Shortcut & Startup — but then a pinned icon has no window to reopen and has to start the program again, permission prompt and all, which looks like GlassShark opening twice. GlassShark keeps monitoring either way; closing never quits it.
>
> The same panel lists every shortcut that launches GlassShark and flags any still pointing at an older copy — a build folder you have since deleted, for example. A stale shortcut starts that other copy rather than reopening the running one, which looks like GlassShark opening twice.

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
* **.NET 9 SDK** — only needed to build the ETW helper that measures per-app bytes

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
The installer packages the ETW helper as a resource, so build it first—`electron-builder` fails on the missing file otherwise:
```bash
dotnet publish helper/GlassSharkEtw/GlassSharkEtw.csproj -c Release
npm run dist:win
```
To check a helper you have built, run `helper/spike/Test-EtwHelper.ps1` from an elevated PowerShell. It reports attributed bytes against the adapter's own counters, and `-GenerateLoopback` pushes a known number of local bytes through as a positive control.

---

## Privacy & Security

* **Local-first telemetry & transparent optional lookups:** GlassShark runs locally on your machine with no analytics backend and no external font/CDN fetches on launch. Remote public IP geolocation for the World Map is cached locally on disk for 7 days and can be turned off in one click (`GeoIP: Off`).
* **Driverless measurement, no kernel module:** per-app byte accounting uses Event Tracing for Windows through a small bundled helper (`resources\glassshark-etw.exe`, built from `helper/GlassSharkEtw` in this repository). GlassShark installs no kernel driver and injects nothing into other processes. The helper reports only aggregate byte counts back to GlassShark, writes no capture file, and exits when GlassShark does.
* **Fail-closed encrypted local storage:** Optional eero sync tokens and AI API keys are encrypted at rest with Windows DPAPI (`Electron safeStorage`) and are never written in plaintext—GlassShark refuses to store credentials if OS encryption is unavailable.
* **Fail-closed SHA-256 update verification:** Built-in GitHub updates strictly verify every downloaded release against `SHA256SUMS.txt` and discard unverified downloads.
* See [SECURITY.md](SECURITY.md) for vulnerability reporting and security architecture details.

---

## Contributing & License

Contributions, bug reports, and ideas are welcome—see [CONTRIBUTING.md](CONTRIBUTING.md) to get started.

GlassShark is released under the **[MIT License](LICENSE)**.
