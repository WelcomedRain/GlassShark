# Contributing to GlassShark

Thanks for your interest in contributing to **GlassShark**! Bug reports, UX/design suggestions, and pull requests are all welcome.

## Getting Started

### Prerequisites
* **Windows 11** (for native firewall & Electron desktop features; the React UI also runs in browser demo mode on any OS)
* **Node.js 22+**

### Local Development
```bash
git clone https://github.com/WelcomedRain/GlassShark.git
cd GlassShark
npm install --legacy-peer-deps
npm run dev
```
Open `http://localhost:3000` to preview the UI in browser demo mode, or run the Electron desktop app with:
```bash
npm run build:electron
npm run electron:start
```

## Before Submitting a Pull Request
1. Run `npm run lint` (`tsc --noEmit`) and verify there are zero TypeScript errors.
2. Run `npm run build:electron` to verify the production web bundle builds cleanly.
3. Keep changes focused and clearly described in your PR summary.
4. Never commit `.env` files, personal API keys, or local network captures.

## Opening an Issue
* **Bug reports:** Include your GlassShark version, Windows version, and steps to reproduce (screenshots are always helpful—please mask any personal public IPs).
* **Feature ideas:** Describe the real-world monitoring or security problem you're trying to solve.
