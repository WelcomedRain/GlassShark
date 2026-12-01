import type { AiAnalystConfig, AiEvaluationMessage, AiEvaluationResult } from '../types/desktop';
import type { NetworkApp, SecurityAlert, ThreatIntervention } from '../types/network';

const MAC_REGEX = /\b([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}\b/g;
const USER_PATH_REGEX = /[A-Za-z]:\\Users\\[^\\/\s]+/gi;

export function redactWindowsPaths(text: string): string {
  return text.replace(USER_PATH_REGEX, '%USERPROFILE%');
}

export function extractMacOui(text: string): string | null {
  const m = text.match(MAC_REGEX);
  if (!m || !m[0]) return null;
  const parts = m[0].toUpperCase().replace(/-/g, ':').split(':');
  return parts.slice(0, 3).join(':');
}

export function sanitizeTextForAi(
  text: string,
  opts: { redactSensitive?: boolean; macOuiOnly?: boolean } = {}
): string {
  let out = text || '';
  if (opts.redactSensitive !== false) {
    out = redactWindowsPaths(out);
  }
  if (opts.macOuiOnly !== false) {
    out = out.replace(MAC_REGEX, (full) => {
      const prefix = full.toUpperCase().replace(/-/g, ':').split(':').slice(0, 3).join(':');
      return `${prefix}:XX:XX:XX`;
    });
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
    title: sanitizeTextForAi(alert.title, { redactSensitive, macOuiOnly }),
    description: sanitizeTextForAi(alert.description, { redactSensitive, macOuiOnly }),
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

  if (linkedApp) {
    payload.process = {
      name: linkedApp.name,
      binary: linkedApp.binaryName,
      publisher: linkedApp.publisher || 'Unknown',
      signed: Boolean(linkedApp.signed),
      category: linkedApp.category,
      risk_level: linkedApp.riskLevel,
      firewall_state: linkedApp.firewallState,
      path: redactSensitive ? redactWindowsPaths(linkedApp.path || '') : linkedApp.path,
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
