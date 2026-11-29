# Installing GlassShark on Windows 11

GlassShark is packaged as a native **Windows 11 Electron desktop application** with a built-in live telemetry and Windows Defender Firewall bridge (using native Windows `PowerShell` and `netsh advfirewall`—no third-party kernel drivers required).

## Prerequisites (Windows 11)
1. Install **Node.js 20 LTS or newer** from [https://nodejs.org](https://nodejs.org).
2. Download or export this project folder onto your Windows 11 PC (for example `C:\Users\<YourName>\GlassShark`).

## Build the Windows 11 `.exe` Installer
Open **Windows Terminal** (or **PowerShell**) inside the project folder and run:

```powershell
npm install
npm run dist:win
```

When the build finishes, open the **`release/`** folder:
- **`GlassShark Setup 1.0.0.exe`** — Standard Windows 11 installer (adds Start Menu & Desktop shortcuts, custom install folder, and clean Windows Add/Remove Programs uninstaller).
- Want a standalone zero-install portable `.exe` instead? Run:
  ```powershell
  npm run dist:win:portable
  ```
  This creates `release\GlassShark-1.0.0-Portable.exe`.

## Running with Live Firewall Protection
- **Live Traffic, Processes, DNS & LAN Monitoring**: Works immediately when you launch GlassShark.
- **Blocking Apps, IPs, Domains, Ports & Lockdown Mode**: Uses Windows Defender Firewall (`GlassShark_*` rules only). The installer requests administrator rights (`highestAvailable`). If you launch without administrator rights, open the **Firewall** tab and click **Relaunch as Administrator**.

## System Tray & Background Monitoring
- Clicking the window **X** (Close) button hides GlassShark to the **Windows 11 system tray** on the right side of the taskbar instead of exiting.
- Click the GlassShark tray icon to reopen the window, or right-click it and choose **Quit GlassShark** to fully exit.

## Automatic GitHub Updates
GlassShark includes a built-in GitHub Auto-Updater and a `.github/workflows/release-windows.yml` workflow:
1. Push this project to your GitHub repository.
2. In GlassShark, click **Updates** in the top bar, enter your `owner/repo`, and click **Save Repo**.
3. Whenever you want to publish a new version, bump `version` in `package.json` and push a tag (for example `v1.0.1`), or trigger **Build & Publish Windows Release** from your repository's **Actions** tab.
4. GlassShark automatically checks GitHub on startup and updates itself in place—whether you run the installed app or `release\win-unpacked\GlassShark.exe`.

## Cleaning Up Firewall Rules
Every firewall rule created by GlassShark is prefixed with `GlassShark_`, so it never touches your existing Windows Firewall rules. You can remove all GlassShark rules at any time from an elevated PowerShell prompt:

```powershell
Get-NetFirewallRule -DisplayName 'GlassShark_*' | Remove-NetFirewallRule
```

