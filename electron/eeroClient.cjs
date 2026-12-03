'use strict';

const fs = require('fs');
const https = require('https');
const path = require('path');

const EERO_API_HOST = 'api-user.e2ro.com';
const USER_AGENT = 'GlassShark-Desktop/1.0.23';
const SESSION_FILENAME = 'eero-session.bin';
const NETWORK_PATH_RE = /^\/2\.\d+\/networks\/[A-Za-z0-9_-]{1,64}$/;

function sanitizeText(raw, maxLen = 80) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function normalizeMac(mac) {
  if (typeof mac !== 'string') return '';
  const cleaned = mac.trim().replace(/-/g, ':').toUpperCase();
  return /^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/.test(cleaned) ? cleaned : '';
}

function isIpv4(ip) {
  if (typeof ip !== 'string') return false;
  return /^(\d{1,3}\.){3}\d{1,3}$/.test(ip.trim());
}

function parseSignalDbm(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.round(raw);
  }
  if (typeof raw === 'string') {
    const m = /(-?\d{2,3})\s*dBm/i.exec(raw);
    if (m) return Number(m[1]);
  }
  return undefined;
}

function parseFrequencyBand(dev) {
  const freqRaw =
    dev?.connectivity?.frequency ??
    dev?.interface?.frequency ??
    dev?.connectivity?.rx_rate_info?.channel_width ??
    null;
  const freqStr = String(dev?.connectivity?.frequency ?? dev?.interface?.frequency ?? '').trim();
  if (freqStr) {
    if (/^6(\.|$)/.test(freqStr) || Number(freqStr) >= 5900) return '6 GHz';
    if (/^5(\.|$)/.test(freqStr) || (Number(freqStr) >= 4900 && Number(freqStr) < 5900)) return '5 GHz';
    if (/^2\.4|^2(\.|$)/.test(freqStr) || (Number(freqStr) >= 2400 && Number(freqStr) < 2500)) {
      return '2.4 GHz';
    }
  }
  if (typeof freqRaw === 'number') {
    if (freqRaw >= 5.9 || freqRaw >= 5900) return '6 GHz';
    if (freqRaw >= 4.9 || freqRaw >= 4900) return '5 GHz';
    if (freqRaw >= 2.0) return '2.4 GHz';
  }
  return undefined;
}

function mapConnectionType(dev, wifiBand) {
  const connTypeRaw = String(dev?.connection_type || '').toLowerCase();
  const isWireless =
    typeof dev?.wireless === 'boolean'
      ? dev.wireless
      : connTypeRaw
        ? connTypeRaw !== 'wired' && connTypeRaw !== 'ethernet'
        : true;

  if (!isWireless) return 'Ethernet';
  if (wifiBand === '6 GHz') return 'Wi-Fi 6E';

  const phy = String(
    dev?.connectivity?.rx_rate_info?.phy_type ||
      dev?.connectivity?.tx_rate_info?.phy_type ||
      ''
  ).toUpperCase();
  if (phy.includes('HE') || phy.includes('AX') || phy.includes('EHT') || phy.includes('BE')) {
    return 'Wi-Fi 6';
  }
  if (phy.includes('VHT') || phy.includes('AC')) {
    return 'Wi-Fi 5';
  }
  return 'Wi-Fi';
}

function mapEeroDeviceType(rawType, displayName, manufacturer) {
  const t = String(rawType || '').toLowerCase();
  const hay = `${t} ${displayName || ''} ${manufacturer || ''}`.toLowerCase();

  if (t.includes('router') || t.includes('gateway') || t.includes('eero') || t.includes('network_equipment')) {
    return 'Router';
  }
  if (t.includes('printer') || hay.includes('printer')) return 'Printer';
  if (t.includes('nas') || t.includes('storage') || hay.includes('synology') || hay.includes('qnap')) {
    return 'NAS';
  }
  if (
    t.includes('phone') ||
    t.includes('mobile') ||
    t.includes('tablet') ||
    t.includes('watch') ||
    t.includes('handheld') ||
    hay.includes('iphone') ||
    hay.includes('ipad') ||
    hay.includes('pixel')
  ) {
    return 'Phone';
  }
  if (t.includes('laptop') || t.includes('notebook') || hay.includes('macbook')) {
    return 'Laptop';
  }
  if (
    t.includes('desktop') ||
    t.includes('computer') ||
    t.includes('workstation') ||
    t.includes('server') ||
    t.includes('pc')
  ) {
    return 'Workstation';
  }
  if (
    t.includes('media') ||
    t.includes('tv') ||
    t.includes('television') ||
    t.includes('audio') ||
    t.includes('speaker') ||
    t.includes('game') ||
    t.includes('console') ||
    t.includes('streaming') ||
    hay.includes('apple tv') ||
    hay.includes('roku') ||
    hay.includes('sonos') ||
    hay.includes('playstation') ||
    hay.includes('xbox') ||
    hay.includes('nintendo')
  ) {
    return 'Media';
  }
  if (
    t.includes('iot') ||
    t.includes('camera') ||
    t.includes('thermostat') ||
    t.includes('light') ||
    t.includes('plug') ||
    t.includes('switch') ||
    t.includes('sensor') ||
    t.includes('hub') ||
    t.includes('home') ||
    t.includes('appliance') ||
    t.includes('security') ||
    t.includes('vacuum') ||
    t.includes('garage')
  ) {
    return 'IoT';
  }
  return 'Unknown';
}

function eeroRequest({ method = 'GET', apiPath, body = null, token = null, timeoutMs = 15000 }) {
  return new Promise((resolve, reject) => {
    if (typeof apiPath !== 'string' || !apiPath.startsWith('/2.')) {
      reject(new Error('Invalid eero API path.'));
      return;
    }

    const payload = body ? JSON.stringify(body) : null;
    const headers = {
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
    };
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    if (token) {
      headers.Cookie = `s=${token}`;
    }

    const req = https.request(
      {
        hostname: EERO_API_HOST,
        port: 443,
        path: apiPath,
        method,
        headers,
        timeout: timeoutMs,
        rejectUnauthorized: true,
      },
      (res) => {
        const chunks = [];
        let total = 0;
        const maxBytes = 4 * 1024 * 1024;

        res.on('data', (chunk) => {
          total += chunk.length;
          if (total > maxBytes) {
            req.destroy(new Error('eero response exceeded size limit.'));
            return;
          }
          chunks.push(chunk);
        });

        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            // Non-JSON error body
          }
          const status = res.statusCode || 0;
          const apiCode = json?.meta?.code ?? status;
          if (status >= 200 && status < 300 && apiCode >= 200 && apiCode < 300) {
            resolve({ status, data: json?.data ?? json });
            return;
          }
          const errMsg =
            sanitizeText(json?.meta?.error || json?.error || '', 180) ||
            (status === 401 || status === 403
              ? 'eero session expired or unauthorized.'
              : `eero API request failed (HTTP ${status || apiCode}).`);
          const err = new Error(errMsg);
          err.statusCode = status || apiCode;
          reject(err);
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Connection to eero Cloud timed out.'));
    });

    req.on('error', (err) => {
      reject(new Error(err?.message || 'Unable to reach eero Cloud.'));
    });

    if (payload) {
      req.write(payload);
    }
    req.end();
  });
}

function createEeroClient({ app, safeStorage }) {
  let verifiedToken = null;
  let pendingToken = null;
  let identifier = '';
  let networkName = '';
  let networkPath = '';
  let lastSyncedAt = null;
  let lastEeroNodes = [];
  let lastDeviceCount = 0;

  function getSessionFilePath() {
    return path.join(app.getPath('userData'), SESSION_FILENAME);
  }

  function isEncryptionReady() {
    try {
      return Boolean(safeStorage && safeStorage.isEncryptionAvailable());
    } catch {
      return false;
    }
  }

  function loadPersistedSession() {
    const filePath = getSessionFilePath();
    try {
      if (!fs.existsSync(filePath)) return;
      if (!isEncryptionReady()) return;
      const encryptedBuf = fs.readFileSync(filePath);
      if (!encryptedBuf || encryptedBuf.length === 0) return;
      const decrypted = safeStorage.decryptString(encryptedBuf);
      const parsed = JSON.parse(decrypted);
      if (parsed && typeof parsed.token === 'string' && parsed.token.length >= 8) {
        verifiedToken = parsed.token;
        identifier = sanitizeText(parsed.identifier || '', 120);
        networkName = sanitizeText(parsed.networkName || '', 80);
        if (typeof parsed.networkPath === 'string' && NETWORK_PATH_RE.test(parsed.networkPath)) {
          networkPath = parsed.networkPath;
        }
      }
    } catch {
      // Corrupt or undecryptable session file; ignore and let user sign in cleanly
    }
  }

  function persistSession() {
    if (!verifiedToken) return;
    if (!isEncryptionReady()) {
      // Never write plaintext tokens to disk when OS DPAPI encryption is unavailable
      return;
    }
    try {
      const payload = JSON.stringify({
        token: verifiedToken,
        identifier,
        networkName,
        networkPath,
        savedAt: Date.now(),
      });
      const encrypted = safeStorage.encryptString(payload);
      fs.writeFileSync(getSessionFilePath(), encrypted, { mode: 0o600 });
    } catch {
      // Ignore disk write errors; session remains active in memory
    }
  }

  function clearPersistedSession() {
    verifiedToken = null;
    pendingToken = null;
    networkName = '';
    networkPath = '';
    lastSyncedAt = null;
    lastEeroNodes = [];
    lastDeviceCount = 0;
    try {
      const filePath = getSessionFilePath();
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch {
      // Ignore unlink errors
    }
  }

  // Load any DPAPI-encrypted session saved from a prior run
  loadPersistedSession();

  function getStatus() {
    return {
      connected: Boolean(verifiedToken),
      pendingVerification: Boolean(pendingToken && !verifiedToken),
      identifier,
      networkName,
      lastSyncedAt,
      eeroNodesCount: lastEeroNodes.length,
      deviceCount: lastDeviceCount,
      encryptionAvailable: isEncryptionReady(),
    };
  }

  async function startLogin(rawIdentifier) {
    const cleanId = sanitizeText(rawIdentifier || '', 120);
    if (!cleanId || cleanId.length < 5) {
      return {
        ok: false,
        error: 'Enter the email address or phone number associated with your eero account.',
      };
    }

    try {
      const res = await eeroRequest({
        method: 'POST',
        apiPath: '/2.2/login',
        body: { login: cleanId },
      });

      const userToken = res?.data?.user_token;
      if (typeof userToken !== 'string' || userToken.length < 8) {
        return {
          ok: false,
          error:
            'eero did not return a login session token. Note that Amazon SSO logins are not supported—use a direct eero email or phone login.',
        };
      }

      pendingToken = userToken;
      identifier = cleanId;

      return {
        ok: true,
        status: getStatus(),
        message: `Verification code sent to ${cleanId}. Enter the code from eero to finish connecting.`,
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to start eero sign-in.',
      };
    }
  }

  async function syncDevices() {
    if (!verifiedToken) {
      return {
        ok: false,
        error: 'Not connected to an eero account.',
        status: getStatus(),
      };
    }

    try {
      // 1. Discover user's eero network path via /2.2/account
      if (!networkPath || !NETWORK_PATH_RE.test(networkPath)) {
        const acctRes = await eeroRequest({
          method: 'GET',
          apiPath: '/2.2/account',
          token: verifiedToken,
        });
        const networks = Array.isArray(acctRes?.data?.networks?.data)
          ? acctRes.data.networks.data
          : Array.isArray(acctRes?.data?.networks)
            ? acctRes.data.networks
            : [];
        const primary = networks[0];
        const rawUrl = typeof primary?.url === 'string' ? primary.url.trim() : '';
        if (!NETWORK_PATH_RE.test(rawUrl)) {
          return {
            ok: false,
            error: 'No active eero network was found on this account.',
            status: getStatus(),
          };
        }
        networkPath = rawUrl;
        if (primary?.name) {
          networkName = sanitizeText(primary.name, 80);
        }
        persistSession();
      }

      // 2. Fetch network summary (mesh nodes + WAN info) and full client device table in parallel
      const [netRes, devRes] = await Promise.all([
        eeroRequest({
          method: 'GET',
          apiPath: networkPath,
          token: verifiedToken,
        }),
        eeroRequest({
          method: 'GET',
          apiPath: `${networkPath}/devices`,
          token: verifiedToken,
        }),
      ]);

      const netData = netRes?.data || {};
      if (typeof netData.name === 'string' && netData.name.trim()) {
        networkName = sanitizeText(netData.name, 80);
      }

      const rawEeros = Array.isArray(netData?.eeros?.data)
        ? netData.eeros.data
        : Array.isArray(netData?.eeros)
          ? netData.eeros
          : [];

      const eeroNodes = rawEeros.map((node, idx) => ({
        id: sanitizeText(String(node?.serial || node?.url || `eero-${idx}`), 48),
        location: sanitizeText(node?.location || (node?.is_gateway ? 'Gateway eero' : `eero Node ${idx + 1}`), 60),
        model: sanitizeText(node?.model || 'eero Router', 60),
        isGateway: Boolean(node?.is_gateway),
        ip: isIpv4(node?.ip_address) ? node.ip_address.trim() : '',
        mac: normalizeMac(node?.mac_address || ''),
        status: sanitizeText(node?.status || 'green', 24),
        connectedClientsCount: Number(node?.connected_clients_count) || 0,
        wired: Boolean(node?.wired),
      }));

      const rawDevices = Array.isArray(devRes?.data)
        ? devRes.data
        : Array.isArray(devRes?.data?.devices)
          ? devRes.data.devices
          : [];

      const devices = rawDevices
        .map((dev) => {
          const mac = normalizeMac(dev?.mac || '');
          const ips = Array.isArray(dev?.ips) ? dev.ips : [];
          const ip = isIpv4(dev?.ip)
            ? dev.ip.trim()
            : isIpv4(dev?.ipv4)
              ? dev.ipv4.trim()
              : (ips.find((candidate) => isIpv4(candidate)) || '').trim();

          const nickname = sanitizeText(dev?.nickname || '', 64);
          const displayName = sanitizeText(
            dev?.nickname || dev?.display_name || dev?.hostname || '',
            64
          );
          const hostname = sanitizeText(dev?.hostname || '', 64);
          const manufacturer = sanitizeText(dev?.manufacturer || '', 64);
          const wifiBand = mapConnectionType(dev, parseFrequencyBand(dev)) === 'Ethernet'
            ? undefined
            : parseFrequencyBand(dev);
          const connectionType = mapConnectionType(dev, wifiBand);
          const signalDbm = parseSignalDbm(dev?.connectivity?.signal);
          const eeroNodeName = sanitizeText(dev?.source?.location || '', 60);

          const downMbpsRaw = Number(dev?.usage?.down_mbps);
          const upMbpsRaw = Number(dev?.usage?.up_mbps);
          const downMbps = Number.isFinite(downMbpsRaw) && downMbpsRaw >= 0 ? downMbpsRaw : undefined;
          const upMbps = Number.isFinite(upMbpsRaw) && upMbpsRaw >= 0 ? upMbpsRaw : undefined;

          const formatRateFallback = (rateInfo) => {
            const bps = Number(rateInfo?.rate_bps);
            if (!Number.isFinite(bps) || bps <= 0) return '';
            if (bps >= 1_000_000_000) return `${(bps / 1_000_000_000).toFixed(2)} Gbps`;
            return `${Math.round(bps / 1_000_000)} Mbps`;
          };

          const rxBitrate =
            sanitizeText(dev?.connectivity?.rx_bitrate || '', 32) ||
            formatRateFallback(dev?.connectivity?.rx_rate_info) ||
            undefined;
          const txBitrate =
            sanitizeText(dev?.connectivity?.tx_bitrate || '', 32) ||
            formatRateFallback(dev?.connectivity?.tx_rate_info) ||
            undefined;
          const channelWidth =
            sanitizeText(
              String(
                dev?.connectivity?.rx_rate_info?.channel_width ||
                  dev?.connectivity?.tx_rate_info?.channel_width ||
                  ''
              ),
              24
            ) || undefined;
          const profileName = sanitizeText(dev?.profile?.name || '', 60) || undefined;

          return {
            mac,
            ip,
            nickname,
            hostname,
            displayName,
            manufacturer,
            deviceType: mapEeroDeviceType(dev?.device_type, displayName, manufacturer),
            rawDeviceType: sanitizeText(dev?.device_type || '', 40),
            connected: Boolean(dev?.connected),
            wireless: connectionType !== 'Ethernet',
            connectionType,
            wifiBand,
            signalDbm,
            scoreBars:
              typeof dev?.connectivity?.score_bars === 'number'
                ? dev.connectivity.score_bars
                : undefined,
            eeroNodeName: eeroNodeName || undefined,
            isGuest: Boolean(dev?.is_guest),
            isPrivate: Boolean(dev?.is_private),
            paused: Boolean(dev?.paused),
            downMbps,
            upMbps,
            rxBitrate,
            txBitrate,
            channelWidth,
            profileName,
            lastActive: sanitizeText(dev?.last_active || '', 40) || undefined,
          };
        })
        .filter((d) => Boolean(d.mac || d.ip));

      lastSyncedAt = Date.now();
      lastEeroNodes = eeroNodes;
      lastDeviceCount = devices.filter((d) => d.connected).length;
      persistSession();

      return {
        ok: true,
        networkName,
        wanIp: isIpv4(netData?.wan_ip) ? netData.wan_ip.trim() : undefined,
        syncedAt: lastSyncedAt,
        eeroNodes,
        devices,
        status: getStatus(),
      };
    } catch (err) {
      const code = err && typeof err === 'object' ? err.statusCode : 0;
      if (code === 401 || code === 403) {
        clearPersistedSession();
        return {
          ok: false,
          sessionExpired: true,
          error: 'Your eero session expired. Sign in again to refresh device names and mesh links.',
          status: getStatus(),
        };
      }
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to sync devices from eero Cloud.',
        status: getStatus(),
      };
    }
  }

  async function verifyLogin(rawCode) {
    const code = sanitizeText(String(rawCode || ''), 16).replace(/\s+/g, '');
    if (!pendingToken) {
      return {
        ok: false,
        error: 'Start by entering your eero email or phone number to request a verification code.',
      };
    }
    if (!/^[A-Za-z0-9]{4,12}$/.test(code)) {
      return {
        ok: false,
        error: 'Enter the verification code sent to your email or phone.',
      };
    }

    try {
      await eeroRequest({
        method: 'POST',
        apiPath: '/2.2/login/verify',
        body: { code },
        token: pendingToken,
      });

      verifiedToken = pendingToken;
      pendingToken = null;
      networkPath = '';
      persistSession();

      const syncRes = await syncDevices();
      return {
        ...syncRes,
        ok: true,
        verified: true,
        status: getStatus(),
      };
    } catch (err) {
      return {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : 'Verification code was rejected by eero. Please check the code and try again.',
      };
    }
  }

  async function disconnect() {
    const tokenToRevoke = verifiedToken || pendingToken;
    clearPersistedSession();
    identifier = '';
    if (tokenToRevoke) {
      try {
        await eeroRequest({
          method: 'POST',
          apiPath: '/2.2/logout',
          token: tokenToRevoke,
          timeoutMs: 5000,
        });
      } catch {
        // Best-effort remote revoke; local session is already wiped
      }
    }
    return {
      ok: true,
      status: getStatus(),
    };
  }

  return {
    getStatus,
    startLogin,
    verifyLogin,
    syncDevices,
    disconnect,
  };
}

module.exports = {
  createEeroClient,
};
