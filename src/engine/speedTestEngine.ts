export type SpeedTestPhase =
  | 'idle'
  | 'connecting'
  | 'ping'
  | 'download'
  | 'upload'
  | 'complete'
  | 'error';

export type SpeedTestMode = 'multi' | 'single' | 'combined';

export interface SpeedTestMeta {
  clientIp: string;
  isp: string;
  asn: string;
  city: string;
  region: string;
  country: string;
  serverColo: string;
  provider: string;
}

export interface SpeedTestSample {
  tSec: number;
  mbps: number;
  phase: 'download' | 'upload';
  stage?: 'single' | 'multi';
}

export interface SingleStreamSummary {
  downloadMbps: number;
  downloadPeakMbps: number;
  uploadMbps: number;
  uploadPeakMbps: number;
  pingMs?: number;
  jitterMs?: number;
}

export interface SpeedTestProgress {
  phase: SpeedTestPhase;
  mode?: SpeedTestMode;
  progressPct: number;
  liveMbps: number;
  meta?: SpeedTestMeta;
  pingMs?: number;
  jitterMs?: number;
  downloadMbps?: number;
  downloadPeakMbps?: number;
  uploadMbps?: number;
  uploadPeakMbps?: number;
  loadedDownloadPingMs?: number | null;
  loadedUploadPingMs?: number | null;
  sample?: SpeedTestSample;
}

export interface SpeedTestRecord {
  id: string;
  timestamp: number;
  mode?: SpeedTestMode;
  meta: SpeedTestMeta;
  localLinkLabel?: string;
  pingMs: number;
  minPingMs: number;
  maxPingMs: number;
  jitterMs: number;
  packetLossPct: number;
  downloadMbps: number;
  downloadPeakMbps: number;
  downloadBytes: number;
  loadedDownloadPingMs: number;
  uploadMbps: number;
  uploadPeakMbps: number;
  uploadBytes: number;
  loadedUploadPingMs: number;
  downloadSamples: SpeedTestSample[];
  uploadSamples: SpeedTestSample[];
  singleStream?: SingleStreamSummary;
}

export interface SpeedTestRunResult extends Partial<SpeedTestRecord> {
  ok: boolean;
  cancelled?: boolean;
  error?: string;
}

const COLO_CITY_MAP: Record<string, string> = {
  ATL: 'Atlanta, US',
  BOS: 'Boston, US',
  CLT: 'Charlotte, US',
  CMH: 'Columbus, US',
  DEN: 'Denver, US',
  DFW: 'Dallas, US',
  DTW: 'Detroit, US',
  EWR: 'Newark, US',
  IAD: 'Ashburn, US',
  IAH: 'Houston, US',
  IND: 'Indianapolis, US',
  JFK: 'New York, US',
  LAS: 'Las Vegas, US',
  LAX: 'Los Angeles, US',
  MCI: 'Kansas City, US',
  MIA: 'Miami, US',
  MSP: 'Minneapolis, US',
  ORD: 'Chicago, US',
  PDX: 'Portland, US',
  PHL: 'Philadelphia, US',
  PHX: 'Phoenix, US',
  PIT: 'Pittsburgh, US',
  RDU: 'Raleigh, US',
  SAN: 'San Diego, US',
  SEA: 'Seattle, US',
  SFO: 'San Francisco, US',
  SJC: 'San Jose, US',
  SLC: 'Salt Lake City, US',
  STL: 'St. Louis, US',
  TPA: 'Tampa, US',
  YYZ: 'Toronto, CA',
  YVR: 'Vancouver, CA',
  YUL: 'Montreal, CA',
  LHR: 'London, UK',
  FRA: 'Frankfurt, DE',
  AMS: 'Amsterdam, NL',
  CDG: 'Paris, FR',
  MAD: 'Madrid, ES',
  MXP: 'Milan, IT',
  ZRH: 'Zurich, CH',
  SIN: 'Singapore, SG',
  NRT: 'Tokyo, JP',
  SYD: 'Sydney, AU',
  GRU: 'São Paulo, BR',
};

export function formatColoName(colo?: string): string {
  if (!colo) return 'Nearest Edge Server';
  const upper = colo.toUpperCase();
  const mapped = COLO_CITY_MAP[upper];
  return mapped ? `${mapped} (${upper})` : `Edge PoP (${upper})`;
}

export function maskIpAddress(ip: string): string {
  if (!ip) return 'Hidden';
  if (ip.includes(':')) {
    const parts = ip.split(':');
    return `${parts[0] || '••••'}:${parts[1] || '••••'}:••••:••••`;
  }
  const parts = ip.split('.');
  if (parts.length === 4) {
    return `${parts[0]}.${parts[1]}.•••.•••`;
  }
  return '•••.•••.•••.•••';
}

export interface BufferbloatGrade {
  grade: 'A+' | 'A' | 'B' | 'C' | 'D';
  label: string;
  deltaMs: number;
  tone: 'emerald' | 'sky' | 'amber' | 'red';
}

export function evaluateBufferbloat(
  idlePingMs: number,
  loadedDownMs: number,
  loadedUpMs: number
): BufferbloatGrade {
  const worstLoaded = Math.max(loadedDownMs || idlePingMs, loadedUpMs || idlePingMs);
  const delta = Math.max(0, Math.round((worstLoaded - idlePingMs) * 10) / 10);
  if (delta <= 10) {
    return { grade: 'A+', label: 'Ultra-Responsive', deltaMs: delta, tone: 'emerald' };
  }
  if (delta <= 30) {
    return { grade: 'A', label: 'Low Bloat', deltaMs: delta, tone: 'emerald' };
  }
  if (delta <= 70) {
    return { grade: 'B', label: 'Moderate Load Lag', deltaMs: delta, tone: 'sky' };
  }
  if (delta <= 160) {
    return { grade: 'C', label: 'Elevated Bloat', deltaMs: delta, tone: 'amber' };
  }
  return { grade: 'D', label: 'Heavy Bufferbloat', deltaMs: delta, tone: 'red' };
}

export function formatTransferDuration(gigabytes: number, mbps: number): string {
  if (!Number.isFinite(mbps) || mbps <= 0.05) return '—';
  const totalMegabits = gigabytes * 8 * 1000;
  const seconds = totalMegabits / mbps;
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))}s`;
  const mins = Math.floor(seconds / 60);
  const remSec = Math.round(seconds % 60);
  if (mins < 60) return `${mins}m ${remSec}s`;
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  return `${hrs}h ${remMin}m`;
}

export function formatSpeedValue(mbps: number): { value: string; unit: 'Mbps' | 'Gbps' } {
  if (!Number.isFinite(mbps) || mbps < 0) return { value: '0.0', unit: 'Mbps' };
  if (mbps >= 1000) {
    return { value: (mbps / 1000).toFixed(2), unit: 'Gbps' };
  }
  if (mbps >= 100) {
    return { value: mbps.toFixed(1), unit: 'Mbps' };
  }
  return { value: mbps.toFixed(1), unit: 'Mbps' };
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function computeJitter(values: number[]): number {
  if (values.length < 2) return 0;
  let sum = 0;
  for (let i = 1; i < values.length; i++) {
    sum += Math.abs(values[i] - values[i - 1]);
  }
  return sum / (values.length - 1);
}

/**
 * Browser-side real Internet Speed Test using Cloudflare Global Edge CORS endpoints.
 * Used when running GlassShark in a web browser; the Windows desktop app automatically
 * uses the native multi-socket Node.js engine in electron/speedTest.cjs.
 */
export async function runBrowserSpeedTest(
  signal: AbortSignal,
  onProgress: (p: SpeedTestProgress) => void,
  mode: SpeedTestMode = 'multi'
): Promise<SpeedTestRunResult> {
  const BASE = 'https://speed.cloudflare.com';
  const testMode: SpeedTestMode = mode === 'single' ? 'single' : 'multi';

  try {
    onProgress({ phase: 'connecting', mode: testMode, progressPct: 2, liveMbps: 0 });

    let meta: SpeedTestMeta = {
      clientIp: '',
      isp: 'Your ISP',
      asn: '',
      city: '',
      region: '',
      country: '',
      serverColo: '',
      provider: 'Cloudflare Global Edge',
    };

    try {
      const metaRes = await fetch(`${BASE}/meta`, {
        cache: 'no-store',
        signal,
      });
      if (metaRes.ok) {
        const d = await metaRes.json();
        meta = {
          clientIp: typeof d.clientIp === 'string' ? d.clientIp : '',
          isp: typeof d.asOrganization === 'string' && d.asOrganization ? d.asOrganization : 'Your ISP',
          asn: d.asn ? `AS${d.asn}` : '',
          city: typeof d.city === 'string' ? d.city : '',
          region: typeof d.region === 'string' ? d.region : '',
          country: typeof d.country === 'string' ? d.country : '',
          // Once the airport code itself, now an object holding it.
          serverColo: String((typeof d.colo === 'string' ? d.colo : d.colo?.iata) ?? '').toUpperCase(),
          provider: 'Cloudflare Global Edge',
        };
      }
    } catch (err) {
      if (signal.aborted) throw err;
    }

    onProgress({ phase: 'ping', mode: testMode, progressPct: 5, liveMbps: 0, meta });

    // Ping phase (warmup + 8 probes)
    const pingRtts: number[] = [];
    let pingFails = 0;
    try {
      await fetch(`${BASE}/__down?bytes=0&w=${Date.now()}`, { cache: 'no-store', signal });
    } catch (err) {
      if (signal.aborted) throw err;
    }

    const totalProbes = 8;
    for (let i = 0; i < totalProbes; i++) {
      if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      const t0 = performance.now();
      try {
        const r = await fetch(`${BASE}/__down?bytes=0&p=${i}&t=${Date.now()}`, {
          cache: 'no-store',
          signal,
        });
        await r.arrayBuffer();
        pingRtts.push(performance.now() - t0);
      } catch (err) {
        if (signal.aborted) throw err;
        pingFails++;
      }
      onProgress({
        phase: 'ping',
        mode: testMode,
        progressPct: Math.round(5 + ((i + 1) / totalProbes) * 10),
        liveMbps: 0,
        meta,
        pingMs: pingRtts.length ? round1(median(pingRtts)) : 0,
        jitterMs: pingRtts.length >= 2 ? round1(computeJitter(pingRtts)) : 0,
      });
    }

    if (pingRtts.length === 0) {
      throw new Error(
        'Could not reach Cloudflare speed test servers from this browser context.'
      );
    }

    const pingMs = round1(median(pingRtts));
    const minPingMs = round1(Math.min(...pingRtts));
    const maxPingMs = round1(Math.max(...pingRtts));
    const jitterMs = round1(computeJitter(pingRtts));
    const packetLossPct = round1((pingFails / totalProbes) * 100);

    // Download phase (6 concurrent streams in multi mode, 1 in single mode)
    const downStreamCount = testMode === 'single' ? 1 : 6;
    const downDurationMs = 7500;
    const downRampMs = 1200;
    const downStart = performance.now();
    const downEnd = downStart + downDurationMs;
    const downSamples: SpeedTestSample[] = [];
    const loadedDownPings: number[] = [];
    let downBytes = 0;
    let downLastBytes = 0;
    let downLastTick = downStart;
    let downRampBytes = 0;
    let downRampDone = false;
    let downEma = 0;
    let downPeak = 0;

    const downCtrl = new AbortController();
    const relayAbort = () => downCtrl.abort();
    signal.addEventListener('abort', relayAbort, { once: true });

    const downTicker = window.setInterval(() => {
      const now = performance.now();
      const elapsed = now - downStart;
      const dtSec = Math.max(0.05, (now - downLastTick) / 1000);
      const dBytes = downBytes - downLastBytes;
      downLastBytes = downBytes;
      downLastTick = now;

      if (!downRampDone && elapsed >= downRampMs) {
        downRampBytes = downBytes;
        downRampDone = true;
      }

      const instMbps = (dBytes * 8) / (dtSec * 1_000_000);
      downEma = downEma === 0 ? instMbps : downEma * 0.6 + instMbps * 0.4;
      if (elapsed >= 500 && downEma > downPeak) downPeak = downEma;

      const sample: SpeedTestSample = {
        tSec: round2(elapsed / 1000),
        mbps: round1(downEma),
        phase: 'download',
      };
      downSamples.push(sample);
      onProgress({
        phase: 'download',
        mode: testMode,
        progressPct: Math.round(15 + Math.min(1, elapsed / downDurationMs) * 42),
        liveMbps: round1(downEma),
        meta,
        pingMs,
        jitterMs,
        downloadMbps: round1(downEma),
        downloadPeakMbps: round1(downPeak),
        loadedDownloadPingMs: loadedDownPings.length ? round1(median(loadedDownPings)) : null,
        sample,
      });

      if (now >= downEnd) {
        downCtrl.abort();
      }
    }, 130);

    const runDownStream = async (idx: number) => {
      while (!signal.aborted && !downCtrl.signal.aborted && performance.now() < downEnd) {
        try {
          const chunkSize = downBytes > 10_000_000 ? 25_000_000 : 8_000_000;
          const res = await fetch(
            `${BASE}/__down?bytes=${chunkSize}&s=${idx}&r=${Math.random()}`,
            { cache: 'no-store', signal: downCtrl.signal }
          );
          const reader = res.body?.getReader();
          if (reader) {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value) downBytes += value.byteLength;
              if (performance.now() >= downEnd) {
                await reader.cancel().catch(() => {});
                break;
              }
            }
          } else {
            const buf = await res.arrayBuffer();
            downBytes += buf.byteLength;
          }
        } catch {
          break;
        }
      }
    };

    const runDownLoadedPing = async () => {
      while (!signal.aborted && !downCtrl.signal.aborted && performance.now() < downEnd - 400) {
        await new Promise((r) => setTimeout(r, 1100));
        if (signal.aborted || downCtrl.signal.aborted) break;
        const t0 = performance.now();
        try {
          const r = await fetch(`${BASE}/__down?bytes=0&lp=${Date.now()}`, {
            cache: 'no-store',
            signal: downCtrl.signal,
          });
          await r.arrayBuffer();
          loadedDownPings.push(performance.now() - t0);
        } catch {
          // ignore
        }
      }
    };

    try {
      const downWorkers = Array.from({ length: downStreamCount }, (_, i) => runDownStream(i));
      await Promise.all([...downWorkers, runDownLoadedPing()]);
    } finally {
      window.clearInterval(downTicker);
      signal.removeEventListener('abort', relayAbort);
    }

    if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');

    const downElapsed = Math.max(250, performance.now() - downStart);
    const downSteadyMs = downRampDone ? Math.max(500, downElapsed - downRampMs) : downElapsed;
    const downSteadyBytes = downRampDone ? Math.max(0, downBytes - downRampBytes) : downBytes;
    const downloadMbps = round1((downSteadyBytes * 8) / ((downSteadyMs / 1000) * 1_000_000) || downEma);
    const downloadPeakMbps = round1(Math.max(downPeak, downloadMbps));
    const loadedDownloadPingMs = loadedDownPings.length ? round1(median(loadedDownPings)) : pingMs;

    // Upload phase (4 concurrent streams in multi mode, 1 in single mode)
    const upStreamCount = testMode === 'single' ? 1 : 4;
    const upDurationMs = 7500;
    const upRampMs = 1200;
    const upStart = performance.now();
    const upEnd = upStart + upDurationMs;
    const upSamples: SpeedTestSample[] = [];
    const loadedUpPings: number[] = [];
    let upBytes = 0;
    let upLastBytes = 0;
    let upLastTick = upStart;
    let upRampBytes = 0;
    let upRampDone = false;
    let upEma = 0;
    let upPeak = 0;

    // Pre-allocate upload payload (4 MB for multi-stream, 2 MB for single-stream)
    const uploadSize = testMode === 'single' ? 2 * 1024 * 1024 : 4 * 1024 * 1024;
    const uploadBuf = new Uint8Array(uploadSize);
    for (let offset = 0; offset < uploadBuf.length; offset += 65536) {
      crypto.getRandomValues(uploadBuf.subarray(offset, offset + 65536));
    }

    const upCtrl = new AbortController();
    const relayUpAbort = () => upCtrl.abort();
    signal.addEventListener('abort', relayUpAbort, { once: true });

    const upTicker = window.setInterval(() => {
      const now = performance.now();
      const elapsed = now - upStart;
      const dtSec = Math.max(0.05, (now - upLastTick) / 1000);
      const dBytes = upBytes - upLastBytes;
      upLastBytes = upBytes;
      upLastTick = now;

      if (!upRampDone && elapsed >= upRampMs) {
        upRampBytes = upBytes;
        upRampDone = true;
      }

      const instMbps = (dBytes * 8) / (dtSec * 1_000_000);
      upEma = upEma === 0 ? instMbps : upEma * 0.55 + instMbps * 0.45;
      if (elapsed >= 500 && upEma > upPeak) upPeak = upEma;

      const sample: SpeedTestSample = {
        tSec: round2(elapsed / 1000),
        mbps: round1(upEma),
        phase: 'upload',
      };
      upSamples.push(sample);
      onProgress({
        phase: 'upload',
        mode: testMode,
        progressPct: Math.round(57 + Math.min(1, elapsed / upDurationMs) * 41),
        liveMbps: round1(upEma),
        meta,
        pingMs,
        jitterMs,
        downloadMbps,
        downloadPeakMbps,
        loadedDownloadPingMs,
        uploadMbps: round1(upEma),
        uploadPeakMbps: round1(upPeak),
        loadedUploadPingMs: loadedUpPings.length ? round1(median(loadedUpPings)) : null,
        sample,
      });

      if (now >= upEnd) {
        upCtrl.abort();
      }
    }, 150);

    const runUpStream = async (idx: number) => {
      while (!signal.aborted && !upCtrl.signal.aborted && performance.now() < upEnd) {
        try {
          const res = await fetch(`${BASE}/__up?s=${idx}&r=${Math.random()}`, {
            method: 'POST',
            body: uploadBuf,
            cache: 'no-store',
            signal: upCtrl.signal,
          });
          await res.text().catch(() => {});
          upBytes += uploadBuf.byteLength;
        } catch {
          break;
        }
      }
    };

    const runUpLoadedPing = async () => {
      while (!signal.aborted && !upCtrl.signal.aborted && performance.now() < upEnd - 400) {
        await new Promise((r) => setTimeout(r, 1100));
        if (signal.aborted || upCtrl.signal.aborted) break;
        const t0 = performance.now();
        try {
          const r = await fetch(`${BASE}/__down?bytes=0&up=${Date.now()}`, {
            cache: 'no-store',
            signal: upCtrl.signal,
          });
          await r.arrayBuffer();
          loadedUpPings.push(performance.now() - t0);
        } catch {
          // ignore
        }
      }
    };

    try {
      const upWorkers = Array.from({ length: upStreamCount }, (_, i) => runUpStream(i));
      await Promise.all([...upWorkers, runUpLoadedPing()]);
    } finally {
      window.clearInterval(upTicker);
      signal.removeEventListener('abort', relayUpAbort);
    }

    if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');

    const upElapsed = Math.max(250, performance.now() - upStart);
    const upSteadyMs = upRampDone ? Math.max(500, upElapsed - upRampMs) : upElapsed;
    const upSteadyBytes = upRampDone ? Math.max(0, upBytes - upRampBytes) : upBytes;
    const uploadMbps = round1((upSteadyBytes * 8) / ((upSteadyMs / 1000) * 1_000_000) || upEma);
    const uploadPeakMbps = round1(Math.max(upPeak, uploadMbps));
    const loadedUploadPingMs = loadedUpPings.length ? round1(median(loadedUpPings)) : pingMs;

    const record: SpeedTestRunResult = {
      ok: true,
      id: `st-${Date.now()}`,
      timestamp: Date.now(),
      mode: testMode,
      meta,
      pingMs,
      minPingMs,
      maxPingMs,
      jitterMs,
      packetLossPct,
      downloadMbps,
      downloadPeakMbps,
      downloadBytes: downBytes,
      loadedDownloadPingMs,
      uploadMbps,
      uploadPeakMbps,
      uploadBytes: upBytes,
      loadedUploadPingMs,
      downloadSamples: downSamples,
      uploadSamples: upSamples,
    };

    onProgress({
      phase: 'complete',
      mode: testMode,
      progressPct: 100,
      liveMbps: downloadMbps,
      meta,
      pingMs,
      jitterMs,
      downloadMbps,
      downloadPeakMbps,
      uploadMbps,
      uploadPeakMbps,
      loadedDownloadPingMs,
      loadedUploadPingMs,
    });

    return record;
  } catch (err) {
    const cancelled =
      signal.aborted ||
      (err instanceof DOMException && err.name === 'AbortError');
    return {
      ok: false,
      cancelled,
      error: cancelled
        ? 'Speed test cancelled.'
        : err instanceof Error
          ? err.message
          : 'Speed test failed to connect.',
    };
  }
}
