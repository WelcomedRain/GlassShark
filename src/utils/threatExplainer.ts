import { ScannedHost, ScannedPort } from '../data/scannerData';
import { isWindowsCoreSystemBinary } from '../engine/windowsLiveAdapter';
import { NetworkApp, SecurityAlert } from '../types/network';

export interface AppImpact {
  kind: 'impact';
  networkRole: string;
  ifYouBlock: string;
  reversible: string;
  commonReasons: string[];
  safetyTier: 'safe-to-block' | 'caution' | 'do-not-block';
  tierNote?: string;
}

const UPDATER_OR_TELEMETRY_RE =
  /update|updater|autoupdate|backgrounddownload|crashpad|telemetry|diag|reporter|feedback|metrics/i;

export function explainAppImpact(app: NetworkApp): AppImpact {
  const name = app.name || app.binaryName;
  const binLower = (app.binaryName || '').toLowerCase();
  const reversible =
    'Reversible anytime — click Allow Traffic here or in Firewall to restore network access immediately.';

  // 1. Core Windows system binaries are load-bearing and must ALWAYS be 'do-not-block'
  if (isWindowsCoreSystemBinary(app.binaryName, app.path)) {
    const isAuthOrNet =
      binLower === 'svchost.exe' ||
      binLower === 'lsass.exe' ||
      binLower === 'system' ||
      binLower === 'services.exe' ||
      binLower === 'csrss.exe' ||
      binLower === 'wininit.exe' ||
      binLower === 'winlogon.exe';

    return {
      kind: 'impact',
      networkRole: isAuthOrNet
        ? `${name} (${app.binaryName}) is a core Windows OS networking, authentication, or service-host process.`
        : `${name} (${app.binaryName}) is a built-in Windows system component located under Windows system directories.`,
      ifYouBlock: isAuthOrNet
        ? 'Blocking this can break DNS resolution, Windows networking, sign-in/authentication, Windows Update, or internet access across multiple apps.'
        : 'Blocking this can disrupt built-in Windows features such as Defender signatures, time sync, search, or OS updates.',
      reversible,
      commonReasons: [
        'Usually best left allowed — if you want to restrict a specific destination, prefer a targeted IP/domain rule instead of blocking the system binary.',
      ],
      safetyTier: 'do-not-block',
      tierNote:
        'Core Windows binary — blocking this process can break essential OS networking or security services.',
    };
  }

  // 2. Non-core background updaters & telemetry helpers (outside C:\Windows\)
  if (UPDATER_OR_TELEMETRY_RE.test(app.binaryName) || UPDATER_OR_TELEMETRY_RE.test(app.name)) {
    return {
      kind: 'impact',
      networkRole: `${name} handles background software update checks, downloads, or diagnostic reporting${
        app.publisher && app.publisher !== 'Unknown Publisher' ? ` for ${app.publisher}` : ''
      }.`,
      ifYouBlock: `Blocking this stops background update checks and telemetry from ${name}. The main application keeps working; it just will not fetch new versions automatically until you allow it again.`,
      reversible,
      commonReasons: [
        'Stop an updater from replacing a version that already works.',
        'Save bandwidth on a metered or tethered connection.',
        'Limit background diagnostic or telemetry traffic.',
      ],
      safetyTier: 'safe-to-block',
      tierNote: 'Background helper — blocking typically affects only automatic updates or telemetry.',
    };
  }

  // 3. Category-driven impact descriptions (grounded in existing app.category)
  switch (app.category) {
    case 'Cloud Sync':
      return {
        kind: 'impact',
        networkRole: `${name} syncs local files and folders with cloud storage${
          app.publisher && app.publisher !== 'Unknown Publisher' ? ` (${app.publisher})` : ''
        }.`,
        ifYouBlock: `Blocking this stops ${name} from uploading or downloading file changes. Files already on this PC stay intact, and syncing resumes automatically when you allow it again.`,
        reversible,
        commonReasons: [
          'Pause heavy background uploads while on a metered connection, VPN, or video call.',
          'Keep local work strictly offline temporarily.',
        ],
        safetyTier: 'safe-to-block',
      };

    case 'Browser':
      return {
        kind: 'impact',
        networkRole: `${name} is a web browser used to load websites, web apps, and extensions.`,
        ifYouBlock: `Blocking this stops ${name} from reaching the internet entirely. Open tabs will fail to load or refresh until you allow it again.`,
        reversible,
        commonReasons: [
          'Silence background traffic from a secondary browser you are not actively using.',
          'Isolate a browser profile temporarily while troubleshooting.',
        ],
        safetyTier: 'caution',
        tierNote: 'All web pages and downloads in this browser will stop working while blocked.',
      };

    case 'Communication':
      return {
        kind: 'impact',
        networkRole: `${name} handles messaging, voice/video calls, or email delivery.`,
        ifYouBlock: `Blocking this stops ${name} from sending or receiving messages, calls, and notifications. Existing local history stays readable, and messages sync once you allow it again.`,
        reversible,
        commonReasons: [
          'Stay focused offline without background call/chat traffic.',
          'Reduce background bandwidth on a metered or slow connection.',
        ],
        safetyTier: 'safe-to-block',
      };

    case 'Media':
      return {
        kind: 'impact',
        networkRole: `${name} streams audio/video, downloads media or game updates, or syncs library metadata.`,
        ifYouBlock: `Blocking this stops ${name} from streaming, downloading updates, or fetching artwork/store pages. Local media or offline modes continue working if the app supports them.`,
        reversible,
        commonReasons: [
          'Prevent large background game or media updates on a metered link.',
          'Keep a local media player strictly offline.',
        ],
        safetyTier: 'safe-to-block',
      };

    case 'Development':
      return {
        kind: 'impact',
        networkRole: `${name} is a developer tool or runtime that may fetch packages, extensions, Git remotes, or telemetry.`,
        ifYouBlock: `Blocking this stops ${name} from reaching package registries, remote repositories, or update servers. Local editing and offline builds continue working, but network-dependent tasks will fail.`,
        reversible,
        commonReasons: [
          'Prevent IDE telemetry or automatic extension/runtime downloads.',
          'Test how a local service or script behaves with no outbound internet.',
        ],
        safetyTier: 'caution',
        tierNote: 'Package installs, remote Git operations, and cloud extensions will fail while blocked.',
      };

    case 'System':
      return {
        kind: 'impact',
        networkRole: `${name} is a system utility or vendor service${
          app.publisher && app.publisher !== 'Unknown Publisher' ? ` from ${app.publisher}` : ''
        }.`,
        ifYouBlock: `Blocking this stops ${name} from checking for updates, licensing, or cloud companion features. Core Windows networking should remain unaffected, though vendor-specific features may pause.`,
        reversible,
        commonReasons: [
          'Stop background driver/vendor update checks or hardware companion telemetry.',
          'Conserve background bandwidth on a metered connection.',
        ],
        safetyTier: 'caution',
        tierNote: 'System utility — verify you do not rely on its background service before blocking.',
      };

    case 'Unknown':
    default: {
      const hasPublisher = Boolean(
        app.publisher && app.publisher !== 'Unknown Publisher' && app.publisher.trim().length > 0
      );
      return {
        kind: 'impact',
        networkRole: hasPublisher
          ? `${name} is a ${app.signed ? 'signed ' : ''}application from ${app.publisher}. GlassShark does not have a specific feature map for what this binary uses the network for.`
          : `GlassShark cannot determine the exact network role of ${name} (${app.binaryName}) from its binary metadata alone.`,
        ifYouBlock: `Blocking this cuts all outbound and inbound network access for ${name}. Any online features, sync, sign-in, or update checks inside this app will stop working until you allow it again.`,
        reversible,
        commonReasons: [
          'Stop background check-ins or telemetry from an app you only use offline.',
          'Test whether the app actually needs internet access to do its job.',
        ],
        safetyTier: 'caution',
        tierNote:
          'Exact dependencies are not known — if something in this app stops working after blocking, you can allow it again in one click.',
      };
    }
  }
}

export interface ThreatExplanation {
  summary: string;
  confidence: 'high' | 'medium' | 'low';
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

  const hasSuspiciousPort = Boolean(host && (host.port === 4444 || host.port === 3333));
  const hasRelayPort = Boolean(host && (host.port === 8080 || host.port === 8443));
  const isTempOrDownloads =
    pathLower.includes('\\temp\\') || pathLower.includes('\\downloads\\');
  const isProgramData = pathLower.includes('\\programdata\\');

  const totalOut = Math.max(app.totalOutBytes, app.outBps);
  const totalIn = Math.max(app.totalInBytes, app.inBps, 1);
  const hasHeavyEgress = totalOut > totalIn * 2.5;
  if (hasHeavyEgress) {
    whyFlagged.push(
      'Unusual upload balance: sending substantially more data out than it receives. Normal software updaters download far more than they upload; sustained one-way egress can indicate file, telemetry, or credential upload.'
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

  // Derive calibrated confidence from observed heuristic signals
  const secondarySignalCount =
    (isProgramData ? 1 : 0) + (hasRelayPort ? 1 : 0) + (hasHeavyEgress ? 1 : 0);
  const confidence: ThreatExplanation['confidence'] =
    hasSuspiciousPort || (!app.signed && isTempOrDownloads)
      ? 'high'
      : !app.signed && secondarySignalCount >= 1
        ? 'medium'
        : 'low';

  const isHighConfidence = confidence === 'high';
  const summary =
    confidence === 'high'
      ? `${app.name} matches multiple high-risk indicators (${
          hasSuspiciousPort ? `port ${host?.port}` : 'unsigned binary in a temporary/downloads folder'
        }) and should be blocked unless you explicitly launched it.`
      : confidence === 'medium'
        ? `${app.name} is unsigned and shows additional atypical network signals; verify that you recognize this binary before leaving it allowed.`
        : !app.signed
          ? `${app.name} is not Authenticode-signed, so GlassShark cannot verify its publisher. No malicious port or temp-folder execution was observed—review whether you recognize it.`
          : `${app.name} triggered a low-confidence heuristic alert. Review its destination and publisher before taking action.`;

  return {
    summary,
    confidence,
    whyFlagged,
    likelyOrigin,
    ifYouBlock: isHighConfidence
      ? 'Safe to block. Windows, your browser, and normal applications will continue working uninterrupted. Active sockets terminate immediately and no further data can leave this process.'
      : 'Low risk to block. Outbound traffic from this binary stops immediately; if a tool you rely on stops working, you can allow it again anytime in Firewall.',
    ifYouAllow: isHighConfidence
      ? `High risk. Permits an unverified program to keep communicating with ${host?.ip ?? 'an external server'} (${host?.country ?? 'unknown location'}).`
      : `Allows ${app.name} to continue communicating with ${host?.hostname ?? 'its remote endpoint'} while publisher verification remains unconfirmed.`,
    recommendedAction: isHighConfidence ? 'block' : 'review',
    recommendedLabel:
      confidence === 'high'
        ? 'Recommended: Block immediately'
        : confidence === 'medium'
          ? 'Recommended: Review or block if unrecognized'
          : 'Recommended: Verify publisher before trusting',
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
      confidence: 'low',
      whyFlagged: [
        `Unknown hardware address joined your local subnet at ${alert.remoteIp ?? 'a new DHCP lease'}.`,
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
    confidence: alert.severity === 'critical' ? 'high' : 'medium',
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
    confidence: isExposed ? 'high' : 'medium',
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
