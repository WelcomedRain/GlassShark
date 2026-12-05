import type { AiAnalystConfig, AiEvaluationMessage, AiEvaluationResult } from '../types/desktop';
import type { NetworkApp, SecurityAlert, ThreatIntervention } from '../types/network';

const MAC_REGEX = /\b([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}\b/g;
const USER_PATH_REGEX = /[A-Za-z]:\\Users\\[^\\/\s]+/gi;
const IPV4_REGEX = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
const IPV6_REGEX = /\b(?:[0-9A-Fa-f]{1,4}:){2,7}[0-9A-Fa-f]{0,4}\b/g;

function isPrivateOrLoopbackIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return false;
  if (parts[0] === 10 || parts[0] === 127) return true;
  if (parts[0] === 192 && parts[1] === 168) return true;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  if (parts[0] === 169 && parts[1] === 254) return true;
  return false;
}

export function redactWindowsPaths(text: string): string {
  return text.replace(USER_PATH_REGEX, '%USERPROFILE%');
}

export function redactSensitiveIps(text: string, allowedEndpointIp?: string): string {
  let out = text.replace(IPV4_REGEX, (ip) => {
    if (allowedEndpointIp && ip === allowedEndpointIp) return ip;
    if (isPrivateOrLoopbackIpv4(ip)) {
      const parts = ip.split('.');
      return `${parts[0]}.${parts[1]}.${parts[2]}.x`;
    }
    return '[REDACTED_IP]';
  });
  out = out.replace(IPV6_REGEX, (ip) => {
    if (allowedEndpointIp && ip === allowedEndpointIp) return ip;
    return '[REDACTED_IPV6]';
  });
  return out;
}

export function extractMacOui(text: string): string | null {
  const m = text.match(MAC_REGEX);
  if (!m || !m[0]) return null;
  const parts = m[0].toUpperCase().replace(/-/g, ':').split(':');
  return parts.slice(0, 3).join(':');
}

export function sanitizeTextForAi(
  text: string,
  opts: { redactSensitive?: boolean; macOuiOnly?: boolean; allowedEndpointIp?: string } = {}
): string {
  let out = text || '';
  // Redact MAC suffixes first so 6-byte colon-separated MACs aren't mistaken for IPv6
  if (opts.macOuiOnly !== false) {
    out = out.replace(MAC_REGEX, (full) => {
      const prefix = full.toUpperCase().replace(/-/g, ':').split(':').slice(0, 3).join(':');
      return `${prefix}:XX:XX:XX`;
    });
  }
  if (opts.redactSensitive !== false) {
    out = redactWindowsPaths(out);
    out = redactSensitiveIps(out, opts.allowedEndpointIp);
  }
  return out;
}

export function buildSanitizedAlertPayload(
  alert: SecurityAlert,
  linkedApp?: NetworkApp | null,
  config?: Pick<AiAnalystConfig, 'redactSensitive' | 'macOuiOnly'> | null
): Record<string, unknown> {
  const redactSensitive = config?.redactSensitive !== false;
  const macOuiOnly = config?.macOuiOnly !== false;
  const macOui = extractMacOui(`${alert.title} ${alert.description}`);

  const payload: Record<string, unknown> = {
    alert_type: alert.type,
    severity: alert.severity,
    title: sanitizeTextForAi(alert.title, {
      redactSensitive,
      macOuiOnly,
      allowedEndpointIp: alert.remoteIp,
    }),
    description: sanitizeTextForAi(alert.description, {
      redactSensitive,
      macOuiOnly,
      allowedEndpointIp: alert.remoteIp,
    }),
    detected_time_local: new Date(alert.timestamp).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    }),
  };

  if (alert.remoteIp) {
    payload.endpoint = alert.remoteIp;
  }
  if (macOui) {
    payload.mac_oui_prefix = macOui;
    if (macOuiOnly) {
      payload.mac_device_suffix = '[REDACTED]';
    }
  }

  const snap = alert.processSnapshot;
  if (snap) {
    const capturedLocal = new Date(snap.capturedAt).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    payload.process = {
      name: alert.appName || snap.binaryName,
      binary: snap.binaryName,
      publisher: snap.publisher || 'Unknown',
      signed: Boolean(snap.signed),
      category: snap.category || linkedApp?.category || 'Other',
      risk_level: snap.riskLevel || linkedApp?.riskLevel || 'safe',
      firewall_state: snap.firewallState || linkedApp?.firewallState || 'allowed',
      path: redactSensitive ? redactWindowsPaths(snap.path || '') : snap.path,
      captured_at_local: capturedLocal,
      process_currently_running: Boolean(linkedApp),
      snapshot_note: `Process details are as observed at ${capturedLocal} when the alert fired, not necessarily current live state.`,
      ...(linkedApp
        ? {
            active_connections: linkedApp.activeConnections,
            top_remote_hosts: linkedApp.hosts.slice(0, 4).map((h) => ({
              host: h.hostname || h.ip,
              ip: h.ip,
              port: h.port,
              protocol: h.protocol,
              asn: h.asn,
              country: h.country,
              suspicious: Boolean(h.suspicious),
            })),
          }
        : {}),
    };
  } else if (linkedApp) {
    payload.process = {
      name: linkedApp.name,
      binary: linkedApp.binaryName,
      publisher: linkedApp.publisher || 'Unknown',
      signed: Boolean(linkedApp.signed),
      category: linkedApp.category,
      risk_level: linkedApp.riskLevel,
      firewall_state: linkedApp.firewallState,
      path: redactSensitive ? redactWindowsPaths(linkedApp.path || '') : linkedApp.path,
      process_currently_running: true,
      active_connections: linkedApp.activeConnections,
      bytes_in: linkedApp.totalInBytes,
      bytes_out: linkedApp.totalOutBytes,
      top_remote_hosts: linkedApp.hosts.slice(0, 4).map((h) => ({
        host: h.hostname || h.ip,
        ip: h.ip,
        port: h.port,
        protocol: h.protocol,
        asn: h.asn,
        country: h.country,
        suspicious: Boolean(h.suspicious),
      })),
    };
  } else if (alert.processPath) {
    payload.process = {
      name: alert.appName || 'Unknown',
      path: redactSensitive ? redactWindowsPaths(alert.processPath) : alert.processPath,
      process_currently_running: false,
    };
  }

  payload.public_ip = '[REDACTED]';
  payload.packet_payload_included = false;
  return payload;
}

export function buildSanitizedPopupPayload(
  popup: ThreatIntervention,
  linkedApp?: NetworkApp | null,
  config?: Pick<AiAnalystConfig, 'redactSensitive' | 'macOuiOnly'> | null
): Record<string, unknown> {
  const syntheticAlert: SecurityAlert = {
    id: popup.alertId,
    timestamp: popup.timestamp,
    severity: popup.tier === 'high-confidence' ? 'critical' : 'warning',
    type: popup.alertType,
    title: popup.title,
    description: popup.reason,
    appId: popup.appId,
    appName: popup.appName,
    processPath: popup.processPath,
    remoteIp: popup.remoteIp,
    remoteHost: popup.remoteHost,
    remotePort: popup.remotePort,
    country: popup.country,
    protocol: popup.protocol,
    acknowledged: false,
  };
  return buildSanitizedAlertPayload(syntheticAlert, linkedApp, config);
}

export function getSuggestedFollowUpChips(alertType: string): string[] {
  const lower = alertType.toLowerCase();
  if (lower.includes('lan') || lower.includes('device')) {
    return [
      'Why might my router not list this IP?',
      'How do I locate this device on my network?',
      'Could this be a mesh node, phone, or smart device?',
    ];
  }
  return [
    'What breaks if I block this?',
    'How do I verify if this app is legitimate?',
    'Why is it using this port or remote endpoint?',
  ];
}

export async function requestAiAlertEvaluation(params: {
  payload: Record<string, unknown>;
  followUpQuestion?: string;
  priorMessages?: AiEvaluationMessage[];
}): Promise<AiEvaluationResult> {
  const api = typeof window !== 'undefined' ? window.glasssharkDesktop : undefined;
  if (!api?.isDesktop || typeof api.aiEvaluateAlert !== 'function') {
    return {
      ok: false,
      needsSetup: true,
      error: 'AI Threat Analyst requires the GlassShark Windows desktop app (where your API key is encrypted with Windows DPAPI).',
    };
  }
  return api.aiEvaluateAlert(params);
}
