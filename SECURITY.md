# Security Policy

## Reporting a Vulnerability

GlassShark is a local-first Windows network monitor and host firewall. If you discover a security vulnerability—such as a privilege-escalation vector, firewall bypass, IPC boundary issue, or unintended data exposure—please report it responsibly rather than opening a public issue.

### How to Report
* **GitHub Private Vulnerability Reporting:** Use the **Security → Advisories → Report a vulnerability** button on the [GlassShark repository](https://github.com/WelcomedRain/GlassShark/security).
* Include a clear description of the issue, steps to reproduce, and the GlassShark version affected.

### Privacy & Security Architecture
* **Local-only telemetry:** All network monitoring, ARP scanning, and firewall rules execute locally on your Windows PC. GlassShark has no backend telemetry servers.
* **Encrypted local credentials:** Optional credentials (eero router sync tokens and AI Threat Analyst API keys) are encrypted at rest using Windows DPAPI (`Electron safeStorage`) and are never written in plaintext or exposed to the renderer process.
* **On-demand AI evaluation:** The optional AI Threat Analyst is off by default, never sends packet payloads or background traffic, and redacts public IPs, Windows user paths, and device MAC suffixes before sending sanitized alert metadata directly to your chosen provider (or 100% offline via Local Ollama).
