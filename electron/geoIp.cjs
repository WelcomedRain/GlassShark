'use strict';

const https = require('https');
const fs = require('fs');
const path = require('path');

const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_CACHE_ENTRIES = 2500;
const MAX_CONCURRENT = 3;
const REQUEST_TIMEOUT_MS = 4500;

const VPN_ORG_RE =
  /\b(nordvpn|nord\s*security|mullvad|proton\s*ag|protonvpn|expressvpn|surfshark|private internet access|cyberghost|windscribe|ivpn|tailscale|wireguard|openvpn|m247|datacamp|torguard|perfect privacy|hide\.me|hotspot shield|purevpn|ipvanish|vyprvpn|mozilla vpn|pia|airvpn)\b/i;

const IPV4_RE =
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

function isPublicRoutableIp(ip) {
  if (!ip || typeof ip !== 'string') return false;
  const s = ip.trim();
  if (!s || s === '0.0.0.0' || s === '::' || s === '::1') return false;
  if (IPV4_RE.test(s)) {
    const parts = s.split('.').map(Number);
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT / Tailscale
    if (a >= 224) return false; // Multicast / reserved
    return true;
  }
  if (s.includes(':')) {
    const lower = s.toLowerCase();
    if (
      lower.startsWith('fe80:') ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('ff') ||
      lower === '::1'
    ) {
      return false;
    }
    return true;
  }
  return false;
}

function fetchHttpsJson(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        timeout: REQUEST_TIMEOUT_MS,
        headers: {
          'User-Agent': 'GlassShark-Desktop/1.0',
          Accept: 'application/json',
        },
      },
      (res) => {
        if ((res.statusCode || 0) >= 400) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode}`));
        }
        let body = '';
        res.on('data', (chunk) => {
          if (body.length < 32 * 1024) body += chunk;
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch (err) {
            reject(err);
          }
        });
        res.on('error', reject);
      }
    );
    req.on('timeout', () => req.destroy(new Error('Timeout')));
    req.on('error', reject);
  });
}

async function queryGeoIpRemote(ip) {
  // Primary: ipwho.is (HTTPS, returns full country name + city + lat/lon + ASN/org)
  try {
    const data = await fetchHttpsJson(`https://ipwho.is/${encodeURIComponent(ip)}`);
    if (data && data.success !== false && data.country_code) {
      const lat = Number(data.latitude);
      const lon = Number(data.longitude);
      const org = String(
        (data.connection && (data.connection.org || data.connection.isp)) || ''
      ).trim();
      const asnNum = data.connection && data.connection.asn ? `AS${data.connection.asn}` : '';
      const asn = asnNum && org ? `${asnNum} ${org}` : org || asnNum || 'Public Internet';
      return {
        country: String(data.country || data.country_code),
        countryCode: String(data.country_code).toUpperCase(),
        city: String(data.city || data.region || '').trim(),
        region: String(data.region || '').trim(),
        lat: Number.isFinite(lat) ? lat : null,
        lon: Number.isFinite(lon) ? lon : null,
        asn,
        org,
        isVpn: VPN_ORG_RE.test(org) || VPN_ORG_RE.test(asn),
        ts: Date.now(),
      };
    }
  } catch {
    // Fall through to ipinfo.io
  }

  // Fallback: ipinfo.io (HTTPS, 50k/mo free tier)
  try {
    const data = await fetchHttpsJson(`https://ipinfo.io/${encodeURIComponent(ip)}/json`);
    if (data && data.country) {
      let lat = null;
      let lon = null;
      if (typeof data.loc === 'string' && data.loc.includes(',')) {
        const [rawLat, rawLon] = data.loc.split(',').map(Number);
        if (Number.isFinite(rawLat) && Number.isFinite(rawLon)) {
          lat = rawLat;
          lon = rawLon;
        }
      }
      const org = String(data.org || '').trim();
      return {
        country: String(data.country),
        countryCode: String(data.country).toUpperCase(),
        city: String(data.city || data.region || '').trim(),
        region: String(data.region || '').trim(),
        lat,
        lon,
        asn: org || 'Public Internet',
        org,
        isVpn: VPN_ORG_RE.test(org),
        ts: Date.now(),
      };
    }
  } catch {
    // Ignore transient network errors
  }

  return null;
}

class GeoIpResolver {
  constructor() {
    this.cache = new Map();
    this.pending = new Set();
    this.queue = [];
    this.inFlight = 0;
    this.enabled = true;
    this.cachePath = null;
    this.saveTimer = null;
    this.failedUntil = new Map();
  }

  init(userDataDir) {
    if (!userDataDir) return;
    this.cachePath = path.join(userDataDir, 'geoip-cache.json');
    try {
      if (fs.existsSync(this.cachePath)) {
        const raw = fs.readFileSync(this.cachePath, 'utf8');
        const parsed = JSON.parse(raw);
        const now = Date.now();
        if (parsed && typeof parsed === 'object') {
          if (typeof parsed.enabled === 'boolean') {
            this.enabled = parsed.enabled;
          }
          const entries = parsed.entries && typeof parsed.entries === 'object' ? parsed.entries : parsed;
          for (const [ip, rec] of Object.entries(entries)) {
            if (
              rec &&
              typeof rec === 'object' &&
              typeof rec.countryCode === 'string' &&
              typeof rec.ts === 'number' &&
              now - rec.ts < CACHE_TTL_MS
            ) {
              this.cache.set(ip, rec);
            }
          }
        }
      }
    } catch {
      // Ignore corrupt cache file
    }
  }

  setEnabled(flag) {
    this.enabled = Boolean(flag);
    if (!this.enabled) {
      this.queue.length = 0;
    }
    this.scheduleSave();
    return this.enabled;
  }

  isEnabled() {
    return this.enabled;
  }

  scheduleSave() {
    if (!this.cachePath) return;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try {
        // Trim oldest entries if cache grows large
        if (this.cache.size > MAX_CACHE_ENTRIES) {
          const sorted = Array.from(this.cache.entries()).sort((a, b) => b[1].ts - a[1].ts);
          this.cache = new Map(sorted.slice(0, MAX_CACHE_ENTRIES));
        }
        const entries = {};
        for (const [ip, rec] of this.cache.entries()) {
          entries[ip] = rec;
        }
        fs.writeFileSync(
          this.cachePath,
          JSON.stringify({ enabled: this.enabled, entries }),
          'utf8'
        );
      } catch {
        // Ignore disk write errors
      }
    }, 3000);
  }

  /**
   * Synchronous non-blocking lookup: returns cached GeoIP record if available,
   * and asynchronously queues unknown public IPs for background resolution.
   */
  lookupCachedOrQueue(ip) {
    if (!isPublicRoutableIp(ip)) return null;
    const key = ip.trim();
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.ts < CACHE_TTL_MS) {
      return hit;
    }
    if (!this.enabled) return null;
    const failExpiry = this.failedUntil.get(key) || 0;
    if (Date.now() < failExpiry) return null;
    if (!this.pending.has(key) && this.queue.length < 60) {
      this.pending.add(key);
      this.queue.push(key);
      this.drainQueue();
    }
    return null;
  }

  drainQueue() {
    if (!this.enabled) return;
    while (this.inFlight < MAX_CONCURRENT && this.queue.length > 0) {
      const ip = this.queue.shift();
      this.inFlight += 1;
      queryGeoIpRemote(ip)
        .then((res) => {
          if (res) {
            this.cache.set(ip, res);
            this.failedUntil.delete(ip);
            this.scheduleSave();
          } else {
            this.failedUntil.set(ip, Date.now() + 5 * 60 * 1000);
          }
        })
        .catch(() => {
          this.failedUntil.set(ip, Date.now() + 5 * 60 * 1000);
        })
        .finally(() => {
          this.pending.delete(ip);
          this.inFlight = Math.max(0, this.inFlight - 1);
          if (this.queue.length > 0 && this.enabled) {
            setTimeout(() => this.drainQueue(), 120);
          }
        });
    }
  }
}

const geoIpResolver = new GeoIpResolver();

module.exports = {
  geoIpResolver,
  isPublicRoutableIp,
};
