import { ScannedHost, ScannedPort } from '../data/scannerData';
import { NetworkApp, SecurityAlert } from '../types/network';

export interface ThreatExplanation {
  summary: string;
  whyFlagged: string[];
  likelyOrigin: string;
  ifYouBlock: string;
  ifYouAllow: string;
  recommendedAction: 'block' | 'review';
  recommendedLabel: string;
}

export function explainAppThreat(app: NetworkApp): ThreatExplanation {
  const pathLower = app.path.toLowerCase();
  const host = app.hosts[0];
  const whyFlagged: string[] = [];

  if (!app.signed) {
    whyFlagged.push(
      `No verified publisher signature. Legitimate system utilities are cryptographically signed by their vendor; an unsigned binary can be silently altered or disguised under a familiar name like "${app.binaryName}".`
    );
  }

  if (pathLower.includes('\\temp\\') || pathLower.includes('\\downloads\\')) {
    whyFlagged.push(
      `Launched from a temporary or public downloads directory (${app.path}) rather than Program Files or Windows\\System32—a common indicator of a dropped script or unauthorized payload.`
    );
  } else if (pathLower.includes('\\programdata\\')) {
    whyFlagged.push(
      `Running from a shared hidden ProgramData folder (${app.path}), where third-party background agents and unwanted persistence tools commonly hide.`
    );
  }

  if (host) {
    if (host.port === 4444) {
      whyFlagged.push(
        `Connecting over raw TCP port 4444 to ${host.ip} (${host.country}). Port 4444 is rarely used by legitimate consumer apps and is frequently associated with remote command-and-control shells.`
      );
    } else if (host.port === 3333) {
      whyFlagged.push(
        `Communicating on TCP port 3333 (${host.hostname}), the standard port for Stratum cryptocurrency mining pools.`
      );
    } else if (host.port === 8080 || host.port === 8443) {
      whyFlagged.push(
        `Using non-standard relay port ${host.port} to reach an unverified hosting provider (${host.asn}) in ${host.country}.`
      );
    }
  }

  const totalOut = Math.max(app.totalOutBytes, app.outBps);
  const totalIn = Math.max(app.totalInBytes, app.inBps, 1);
  if (totalOut > totalIn * 2.5) {
    const ratio = Math.min(99, Math.round(totalOut / totalIn));
    whyFlagged.push(
      `Unusual upload ratio: transmitting roughly ${ratio}× more data out than it receives. Normal software updaters download far more than they upload; heavy one-way egress points to file, telemetry, or credential exfiltration.`
    );
  }

  if (whyFlagged.length === 0 && app.riskReason) {
    whyFlagged.push(app.riskReason);
  }

  // Determine likely origin
  let likelyOrigin =
    'Likely installed alongside a third-party utility or background updater without explicit user consent.';
  if (pathLower.includes('\\temp\\') && app.name.toLowerCase().includes('powershell')) {
    likelyOrigin =
      'Likely triggered by an encoded script, malicious email attachment, or compromised browser download staging files into your Temp folder.';
  } else if (pathLower.includes('\\temp\\')) {
    likelyOrigin =
      'Likely dropped into your user Temp directory by an installer, script, or drive-by download while mimicking the legitimate Windows svchost.exe name.';
  } else if (app.name.toLowerCase().includes('crypto') || host?.port === 3333) {
    likelyOrigin =
      'Likely bundled inside a pirated download, browser extension, or compromised package that installed a background coin-mining worker.';
  } else if (pathLower.includes('\\downloads\\')) {
    likelyOrigin =
      'Originated directly from the Public Downloads folder—consistent with an unverified executable or recon tool launched manually or by another script.';
  } else if (app.riskLevel === 'elevated') {
    likelyOrigin =
      'Typically installed as a background analytics or telemetry helper by a third-party hardware driver or freeware package.';
  }

  const isSuspicious = app.riskLevel === 'suspicious';

  return {
    summary: isSuspicious
      ? `${app.name} shows high-confidence signs of unauthorized network activity and should be blocked immediately.`
      : `${app.name} is an unverified background sender transmitting data to an external VPS; review whether you recognize it.`,
    whyFlagged,
    likelyOrigin,
    ifYouBlock: isSuspicious
      ? 'Safe to block. Windows, your browser, and normal applications will continue working uninterrupted. Active sockets terminate immediately and no further data can leave this process.'
      : 'Low risk to block. It stops background outbound reporting immediately. If a recently installed tool stops syncing or updating, you can re-enable it anytime in Firewall.',
    ifYouAllow: isSuspicious
      ? `High risk. Permits an unsigned program to keep communicating with ${host?.ip ?? 'an external server'} (${host?.country ?? 'unknown location'}), risking data theft, remote access, or wasted CPU/GPU power.`
      : `Allows an unverified process to continue sending background diagnostics or system metadata to ${host?.hostname ?? 'a third-party server'}.`,
    recommendedAction: isSuspicious ? 'block' : 'review',
    recommendedLabel: isSuspicious
      ? 'Recommended: Block immediately'
      : 'Recommended: Block unless you recognize this tool',
  };
}

export function explainAlert(
  alert: SecurityAlert,
  linkedApp?: NetworkApp
): ThreatExplanation | null {
  if (alert.severity === 'info') return null;

  if (linkedApp && linkedApp.riskLevel !== 'safe') {
    return explainAppThreat(linkedApp);
  }

  if (alert.type === 'New LAN Device') {
    return {
      summary:
        'A device that GlassShark has not seen before just obtained an IP address on your local Wi-Fi or Ethernet network.',
      whyFlagged: [
        `Unknown hardware address joined subnet 192.168.1.0/24 at ${alert.remoteIp ?? 'a new DHCP lease'}.`,
        'Many IoT gadgets (smart plugs, ESP32 boards, IP cameras) join quietly and ship with weak defaults or open management ports.',
      ],
      likelyOrigin:
        'Either a newly powered smart-home/IoT device or guest phone on your Wi-Fi—or an unauthorized neighbor/rogue device if you did not add hardware recently.',
      ifYouBlock:
        'Isolating this IP blocks traffic between your workstation and the device without affecting the rest of your internet connection.',
      ifYouAllow:
        'If it is your own gadget, no harm—mark it Trusted in Scanner > LAN Devices. If unrecognized, it shares your local broadcast network and can probe other home devices.',
      recommendedAction: 'review',
      recommendedLabel: 'Recommended: Identify device in Scanner before trusting',
    };
  }

  return {
    summary: alert.title,
    whyFlagged: [alert.description],
    likelyOrigin: alert.processPath
      ? `Originated from executable at ${alert.processPath}.`
      : 'Detected by GlassShark real-time anomaly inspection on your local interface.',
    ifYouBlock:
      'Drops all packets for the involved process or remote IP immediately without impacting unrelated applications.',
    ifYouAllow:
      'Leaves the flagged connection active; monitor outbound transfer volume closely if you choose to keep it open.',
    recommendedAction: alert.severity === 'critical' ? 'block' : 'review',
    recommendedLabel:
      alert.severity === 'critical'
        ? 'Recommended: Block immediately'
        : 'Recommended: Review source before allowing',
  };
}

export function explainScannedHost(host: ScannedHost): ThreatExplanation | null {
  if (host.exposureLevel === 'nominal') return null;

  const exposedPorts = host.ports.filter((p) => p.risk === 'exposed');
  const cautionPorts = host.ports.filter((p) => p.risk === 'caution');
  const whyFlagged: string[] = [];

  for (const p of [...exposedPorts, ...cautionPorts]) {
    if (p.port === 23) {
      whyFlagged.push(
        'Port 23 (Telnet) transmits usernames, passwords, and commands in plain text with zero encryption, and embedded devices often leave factory root logins enabled.'
      );
    } else if (p.port === 554) {
      whyFlagged.push(
        'Port 554 (RTSP) is serving an unauthenticated live video stream—any computer or phone on your local network can view the camera feed without a password.'
      );
    } else if (p.port === 445) {
      whyFlagged.push(
        'Port 445 (SMB File Sharing) is open on the LAN. Normal for a NAS, but it is a frequent lateral-movement target if another device on your network gets infected.'
      );
    } else if (p.port === 22) {
      whyFlagged.push(
        'Port 22 (SSH) exposes remote shell login on this host. Safe on a trusted LAN with SSH keys, risky if password login is weak.'
      );
    } else if (p.port === 8080 || p.port === 8000 || p.port === 80) {
      whyFlagged.push(
        `Port ${p.port} (${p.service}) runs an unencrypted web/debug interface (${p.banner}), meaning credentials or configuration data are sent without HTTPS.`
      );
    }
  }

  const isExposed = host.exposureLevel === 'exposed';

  return {
    summary: isExposed
      ? `${host.hostname} (${host.ip}) has insecure or unauthenticated services open on your local network.`
      : `${host.hostname} (${host.ip}) runs administrative or file-sharing services that are normal for a NAS/server, but worth verifying.`,
    whyFlagged,
    likelyOrigin: isExposed
      ? `Factory firmware configuration on ${host.vendor} hardware (${host.osFingerprint}). Budget IoT modules and IP cameras frequently ship with Telnet or debug endpoints enabled by default.`
      : `Enabled intentionally on ${host.vendor} (${host.osFingerprint}) for local file sharing or administrative access.`,
    ifYouBlock: isExposed
      ? `Blocking ${host.ip} prevents this workstation from talking to the device. To protect your whole network, also disable Telnet/RTSP in the device settings or place it on an isolated Guest/IoT Wi-Fi network.`
      : `Blocking ${host.ip} will cut off your workstation's access to shared NAS drives and admin login on this host—only block if you do not use this server.`,
    ifYouAllow: isExposed
      ? 'Leaving these ports open exposes the device to credential snooping, unauthorized camera viewing, or takeover if any device on your Wi-Fi is compromised.'
      : 'Generally safe on a private home or office network as long as strong passwords are set and ports 22/445 are NOT forwarded from your router to the public internet.',
    recommendedAction: isExposed ? 'block' : 'review',
    recommendedLabel: isExposed
      ? 'Recommended: Isolate device & disable insecure ports'
      : 'Recommended: Verify strong passwords; keep LAN-only',
  };
}

export function explainPortShort(port: ScannedPort): string | null {
  if (port.risk === 'normal') return null;
  switch (port.port) {
    case 23:
      return 'Unencrypted remote shell; often targeted by IoT botnets.';
    case 554:
      return 'Live video stream accessible on LAN without authentication.';
    case 445:
      return 'Windows/Samba file sharing; ensure strong login & never expose to internet.';
    case 22:
      return 'Remote command-line access; verify SSH key or strong password.';
    case 8080:
    case 8000:
    case 80:
      return 'Unencrypted HTTP interface; credentials travel without TLS.';
    default:
      return 'Non-standard open service worth verifying.';
  }
}
