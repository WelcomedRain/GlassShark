'use strict';

const https = require('https');
const crypto = require('crypto');
const { performance } = require('perf_hooks');

const SPEED_HOST = 'speed.cloudflare.com';
const PING_PROBES = 10;
const DOWNLOAD_DURATION_MS = 7500;
const UPLOAD_DURATION_MS = 7000;
const DOWNLOAD_STREAMS = 4;
const UPLOAD_STREAMS = 3;
const SAMPLE_INTERVAL_MS = 120;
const RAMP_UP_DISCARD_MS = 1200;

// Pre-allocated 64KB chunk of incompressible pseudo-random bytes for realistic upload testing
const UPLOAD_CHUNK = crypto.randomBytes(64 * 1024);

let activeRun = null;

function round1(n) {
  return Math.round(n * 10) / 10;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function computeJitter(values) {
  if (values.length < 2) return 0;
  let totalDiff = 0;
  for (let i = 1; i < values.length; i++) {
    totalDiff += Math.abs(values[i] - values[i - 1]);
  }
  return totalDiff / (values.length - 1);
}

function fetchJson(hostname, pathName, timeoutMs, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('Cancelled'));
    const req = https.request(
      {
        hostname,
        port: 443,
        path: pathName,
        method: 'GET',
        timeout: timeoutMs,
        headers: {
          'User-Agent': 'GlassShark-SpeedTest/1.0',
          'Cache-Control': 'no-store',
        },
      },
      (res) => {
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total <= 64 * 1024) chunks.push(chunk);
        });
        res.on('end', () => {
          try {
            const text = Buffer.concat(chunks).toString('utf8');
            resolve(JSON.parse(text));
          } catch (err) {
            reject(err);
          }
        });
        res.on('error', reject);
      }
    );

    const onAbort = () => {
      req.destroy(new Error('Cancelled'));
    };
    signal.addEventListener('abort', onAbort, { once: true });

    req.on('timeout', () => req.destroy(new Error('Request timeout')));
    req.on('error', (err) => {
      signal.removeEventListener('abort', onAbort);
      reject(err);
    });
    req.on('close', () => {
      signal.removeEventListener('abort', onAbort);
    });
    req.end();
  });
}

function singlePingProbe(agent, signal, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('Cancelled'));
    const start = performance.now();
    const req = https.request(
      {
        hostname: SPEED_HOST,
        port: 443,
        path: `/__down?bytes=0&measId=${Math.floor(Math.random() * 1e9)}`,
        method: 'GET',
        agent,
        timeout: timeoutMs,
        headers: {
          'User-Agent': 'GlassShark-SpeedTest/1.0',
          'Cache-Control': 'no-store',
        },
      },
      (res) => {
        const ttfbMs = performance.now() - start;
        res.resume();
        res.on('end', () => resolve(ttfbMs));
        res.on('error', reject);
      }
    );

    const onAbort = () => req.destroy(new Error('Cancelled'));
    signal.addEventListener('abort', onAbort, { once: true });

    req.on('timeout', () => req.destroy(new Error('Ping timeout')));
    req.on('error', (err) => {
      signal.removeEventListener('abort', onAbort);
      reject(err);
    });
    req.on('close', () => {
      signal.removeEventListener('abort', onAbort);
    });
    req.end();
  });
}

async function fetchConnectionMeta(signal) {
  try {
    const data = await fetchJson(SPEED_HOST, '/meta', 4500, signal);
    return {
      clientIp: typeof data.clientIp === 'string' ? data.clientIp : '',
      isp:
        typeof data.asOrganization === 'string' && data.asOrganization.trim()
          ? data.asOrganization.trim()
          : 'Unknown ISP',
      asn: data.asn ? `AS${data.asn}` : '',
      city: typeof data.city === 'string' ? data.city : '',
      region: typeof data.region === 'string' ? data.region : '',
      country: typeof data.country === 'string' ? data.country : '',
      serverColo: typeof data.colo === 'string' ? data.colo.toUpperCase() : '',
      provider: 'Cloudflare Global Edge',
    };
  } catch {
    return {
      clientIp: '',
      isp: 'Your ISP',
      asn: '',
      city: '',
      region: '',
      country: '',
      serverColo: '',
      provider: 'Cloudflare Global Edge',
    };
  }
}

async function runPingPhase(signal, onProgress) {
  const agent = new https.Agent({ keepAlive: true, maxSockets: 2 });
  const rtts = [];
  let failures = 0;

  try {
    // Warm up TLS connection so handshake overhead isn't counted as latency
    try {
      await singlePingProbe(agent, signal, 3500);
    } catch (err) {
      if (signal.aborted) throw err;
    }

    for (let i = 0; i < PING_PROBES; i++) {
      if (signal.aborted) throw new Error('Cancelled');
      try {
        const ms = await singlePingProbe(agent, signal, 2500);
        rtts.push(ms);
      } catch (err) {
        if (signal.aborted) throw err;
        failures++;
      }
      const currentPing = rtts.length ? round1(median(rtts)) : 0;
      const currentJitter = rtts.length >= 2 ? round1(computeJitter(rtts)) : 0;
      onProgress({
        phase: 'ping',
        progressPct: Math.round(((i + 1) / PING_PROBES) * 14),
        liveMbps: 0,
        pingMs: currentPing,
        jitterMs: currentJitter,
      });
    }
  } finally {
    agent.destroy();
  }

  if (rtts.length === 0) {
    throw new Error('Could not reach the speed test server. Check your internet connection.');
  }

  return {
    pingMs: round1(median(rtts)),
    minPingMs: round1(Math.min(...rtts)),
    maxPingMs: round1(Math.max(...rtts)),
    jitterMs: round1(computeJitter(rtts)),
    packetLossPct: round1((failures / PING_PROBES) * 100),
  };
}

async function runDownloadPhase(signal, onSample) {
  const agent = new https.Agent({ keepAlive: true, maxSockets: DOWNLOAD_STREAMS + 2 });
  const pingAgent = new https.Agent({ keepAlive: true, maxSockets: 2 });
  const activeRequests = new Set();
  const samples = [];
  const loadedPings = [];

  let totalBytes = 0;
  let lastBytes = 0;
  let rampBytes = 0;
  let rampRecorded = false;
  let peakMbps = 0;
  let emaMbps = 0;

  const startTime = performance.now();
  let lastTickTime = startTime;
  const endTime = startTime + DOWNLOAD_DURATION_MS;

  const onAbort = () => {
    for (const req of activeRequests) {
      try {
        req.destroy();
      } catch {
        // ignore
      }
    }
  };
  signal.addEventListener('abort', onAbort, { once: true });

  // Measure loaded latency (bufferbloat) concurrently during download saturation
  let loadedPingStopped = false;
  const loadedPingLoop = (async () => {
    try {
      await singlePingProbe(pingAgent, signal, 2000).catch(() => {});
      while (!loadedPingStopped && !signal.aborted && performance.now() < endTime - 300) {
        await new Promise((r) => setTimeout(r, 900));
        if (loadedPingStopped || signal.aborted) break;
        try {
          const ms = await singlePingProbe(pingAgent, signal, 2500);
          if (Number.isFinite(ms) && ms > 0) loadedPings.push(ms);
        } catch {
          // ignore probe timeout during saturation
        }
      }
    } catch {
      // ignore
    }
  })();

  const spawnStream = (streamIdx) =>
    new Promise((resolve) => {
      const nextChunk = () => {
        if (signal.aborted || performance.now() >= endTime) {
          resolve();
          return;
        }
        // Progressive chunk size: first wave 10MB, subsequent waves 25MB to saturate gigabit+ links
        const chunkBytes = totalBytes > 8 * 1024 * 1024 ? 25_000_000 : 10_000_000;
        const req = https.request(
          {
            hostname: SPEED_HOST,
            port: 443,
            path: `/__down?bytes=${chunkBytes}&s=${streamIdx}&r=${Math.floor(Math.random() * 1e9)}`,
            method: 'GET',
            agent,
            timeout: 8000,
            headers: {
              'User-Agent': 'GlassShark-SpeedTest/1.0',
              'Cache-Control': 'no-store',
            },
          },
          (res) => {
            res.on('data', (chunk) => {
              totalBytes += chunk.length;
              if (performance.now() >= endTime) {
                req.destroy();
              }
            });
            res.on('end', () => {
              activeRequests.delete(req);
              if (!signal.aborted && performance.now() < endTime) {
                nextChunk();
              } else {
                resolve();
              }
            });
            res.on('error', () => {
              activeRequests.delete(req);
              resolve();
            });
          }
        );

        activeRequests.add(req);
        req.on('timeout', () => req.destroy());
        req.on('error', () => {
          activeRequests.delete(req);
          resolve();
        });
        req.end();
      };

      nextChunk();
    });

  const ticker = setInterval(() => {
    const now = performance.now();
    const elapsedMs = now - startTime;
    const dtSec = Math.max(0.05, (now - lastTickTime) / 1000);
    const deltaBytes = totalBytes - lastBytes;
    lastBytes = totalBytes;
    lastTickTime = now;

    if (!rampRecorded && elapsedMs >= RAMP_UP_DISCARD_MS) {
      rampBytes = totalBytes;
      rampRecorded = true;
    }

    const instantMbps = (deltaBytes * 8) / (dtSec * 1_000_000);
    emaMbps = emaMbps === 0 ? instantMbps : emaMbps * 0.6 + instantMbps * 0.4;
    if (elapsedMs >= 600 && emaMbps > peakMbps) {
      peakMbps = emaMbps;
    }

    const sample = {
      tSec: round2(elapsedMs / 1000),
      mbps: round1(emaMbps),
      phase: 'download',
    };
    samples.push(sample);

    const frac = Math.min(1, elapsedMs / DOWNLOAD_DURATION_MS);
    onSample({
      phase: 'download',
      progressPct: Math.round(14 + frac * 43),
      liveMbps: round1(emaMbps),
      downloadMbps: round1(emaMbps),
      downloadPeakMbps: round1(peakMbps),
      loadedDownloadPingMs: loadedPings.length ? round1(median(loadedPings)) : null,
      sample,
    });

    if (now >= endTime) {
      for (const req of activeRequests) {
        try {
          req.destroy();
        } catch {
          // ignore
        }
      }
    }
  }, SAMPLE_INTERVAL_MS);

  try {
    await Promise.all(Array.from({ length: DOWNLOAD_STREAMS }, (_, i) => spawnStream(i)));
  } finally {
    loadedPingStopped = true;
    clearInterval(ticker);
    signal.removeEventListener('abort', onAbort);
    agent.destroy();
    pingAgent.destroy();
  }
  await loadedPingLoop.catch(() => {});

  if (signal.aborted) throw new Error('Cancelled');

  const totalElapsedMs = Math.max(250, performance.now() - startTime);
  const steadyMs = rampRecorded ? Math.max(500, totalElapsedMs - RAMP_UP_DISCARD_MS) : totalElapsedMs;
  const steadyBytes = rampRecorded ? Math.max(0, totalBytes - rampBytes) : totalBytes;
  const steadyMbps = (steadyBytes * 8) / ((steadyMs / 1000) * 1_000_000);

  return {
    downloadMbps: round1(steadyMbps > 0 ? steadyMbps : emaMbps),
    downloadPeakMbps: round1(Math.max(peakMbps, steadyMbps)),
    downloadBytes: totalBytes,
    loadedDownloadPingMs: loadedPings.length ? round1(median(loadedPings)) : null,
    samples,
  };
}

async function runUploadPhase(signal, onSample) {
  const agent = new https.Agent({ keepAlive: true, maxSockets: UPLOAD_STREAMS + 2 });
  const pingAgent = new https.Agent({ keepAlive: true, maxSockets: 2 });
  const activeRequests = new Set();
  const samples = [];
  const loadedPings = [];

  let totalBytesSent = 0;
  let lastBytes = 0;
  let rampBytes = 0;
  let rampRecorded = false;
  let peakMbps = 0;
  let emaMbps = 0;

  const startTime = performance.now();
  let lastTickTime = startTime;
  const endTime = startTime + UPLOAD_DURATION_MS;

  const onAbort = () => {
    for (const req of activeRequests) {
      try {
        req.destroy();
      } catch {
        // ignore
      }
    }
  };
  signal.addEventListener('abort', onAbort, { once: true });

  // Measure loaded latency during upload saturation
  let loadedPingStopped = false;
  const loadedPingLoop = (async () => {
    try {
      await singlePingProbe(pingAgent, signal, 2000).catch(() => {});
      while (!loadedPingStopped && !signal.aborted && performance.now() < endTime - 300) {
        await new Promise((r) => setTimeout(r, 900));
        if (loadedPingStopped || signal.aborted) break;
        try {
          const ms = await singlePingProbe(pingAgent, signal, 2500);
          if (Number.isFinite(ms) && ms > 0) loadedPings.push(ms);
        } catch {
          // ignore timeout under load
        }
      }
    } catch {
      // ignore
    }
  })();

  const spawnUploadStream = (streamIdx) =>
    new Promise((resolve) => {
      const nextUpload = () => {
        if (signal.aborted || performance.now() >= endTime) {
          resolve();
          return;
        }
        // 4MB payload per POST, pumped in 64KB chunks with real backpressure so bytesSent reflects actual wire speed
        const chunksPerPost = 64; // 64 * 64KB = 4MB
        const contentLength = chunksPerPost * UPLOAD_CHUNK.length;

        const req = https.request(
          {
            hostname: SPEED_HOST,
            port: 443,
            path: `/__up?s=${streamIdx}&r=${Math.floor(Math.random() * 1e9)}`,
            method: 'POST',
            agent,
            timeout: 8000,
            headers: {
              'User-Agent': 'GlassShark-SpeedTest/1.0',
              'Content-Type': 'application/octet-stream',
              'Content-Length': contentLength,
            },
          },
          (res) => {
            res.resume();
            res.on('end', () => {
              activeRequests.delete(req);
              if (!signal.aborted && performance.now() < endTime) {
                nextUpload();
              } else {
                resolve();
              }
            });
            res.on('error', () => {
              activeRequests.delete(req);
              resolve();
            });
          }
        );

        activeRequests.add(req);
        req.on('timeout', () => req.destroy());
        req.on('error', () => {
          activeRequests.delete(req);
          resolve();
        });

        let writtenChunks = 0;
        const pump = () => {
          if (signal.aborted || performance.now() >= endTime || req.destroyed) {
            try {
              req.destroy();
            } catch {
              // ignore
            }
            return;
          }
          while (writtenChunks < chunksPerPost) {
            writtenChunks++;
            const ok = req.write(UPLOAD_CHUNK, () => {
              totalBytesSent += UPLOAD_CHUNK.length;
            });
            if (!ok) {
              req.once('drain', pump);
              return;
            }
            if (performance.now() >= endTime) {
              try {
                req.destroy();
              } catch {
                // ignore
              }
              return;
            }
          }
          req.end();
        };

        pump();
      };

      nextUpload();
    });

  const ticker = setInterval(() => {
    const now = performance.now();
    const elapsedMs = now - startTime;
    const dtSec = Math.max(0.05, (now - lastTickTime) / 1000);
    const deltaBytes = totalBytesSent - lastBytes;
    lastBytes = totalBytesSent;
    lastTickTime = now;

    if (!rampRecorded && elapsedMs >= RAMP_UP_DISCARD_MS) {
      rampBytes = totalBytesSent;
      rampRecorded = true;
    }

    const instantMbps = (deltaBytes * 8) / (dtSec * 1_000_000);
    emaMbps = emaMbps === 0 ? instantMbps : emaMbps * 0.6 + instantMbps * 0.4;
    if (elapsedMs >= 600 && emaMbps > peakMbps) {
      peakMbps = emaMbps;
    }

    const sample = {
      tSec: round2(elapsedMs / 1000),
      mbps: round1(emaMbps),
      phase: 'upload',
    };
    samples.push(sample);

    const frac = Math.min(1, elapsedMs / UPLOAD_DURATION_MS);
    onSample({
      phase: 'upload',
      progressPct: Math.round(57 + frac * 41),
      liveMbps: round1(emaMbps),
      uploadMbps: round1(emaMbps),
      uploadPeakMbps: round1(peakMbps),
      loadedUploadPingMs: loadedPings.length ? round1(median(loadedPings)) : null,
      sample,
    });

    if (now >= endTime) {
      for (const req of activeRequests) {
        try {
          req.destroy();
        } catch {
          // ignore
        }
      }
    }
  }, SAMPLE_INTERVAL_MS);

  try {
    await Promise.all(Array.from({ length: UPLOAD_STREAMS }, (_, i) => spawnUploadStream(i)));
  } finally {
    loadedPingStopped = true;
    clearInterval(ticker);
    signal.removeEventListener('abort', onAbort);
    agent.destroy();
    pingAgent.destroy();
  }
  await loadedPingLoop.catch(() => {});

  if (signal.aborted) throw new Error('Cancelled');

  const totalElapsedMs = Math.max(250, performance.now() - startTime);
  const steadyMs = rampRecorded ? Math.max(500, totalElapsedMs - RAMP_UP_DISCARD_MS) : totalElapsedMs;
  const steadyBytes = rampRecorded ? Math.max(0, totalBytesSent - rampBytes) : totalBytesSent;
  const steadyMbps = (steadyBytes * 8) / ((steadyMs / 1000) * 1_000_000);

  return {
    uploadMbps: round1(steadyMbps > 0 ? steadyMbps : emaMbps),
    uploadPeakMbps: round1(Math.max(peakMbps, steadyMbps)),
    uploadBytes: totalBytesSent,
    loadedUploadPingMs: loadedPings.length ? round1(median(loadedPings)) : null,
    samples,
  };
}

function cancelSpeedTest() {
  if (activeRun) {
    activeRun.abort();
    activeRun = null;
    return true;
  }
  return false;
}

async function runSpeedTest(emitProgress) {
  if (activeRun) {
    activeRun.abort();
  }
  const controller = new AbortController();
  activeRun = controller;
  const { signal } = controller;

  const safeEmit = (payload) => {
    if (typeof emitProgress === 'function') {
      try {
        emitProgress(payload);
      } catch {
        // ignore closed renderer
      }
    }
  };

  try {
    safeEmit({
      phase: 'connecting',
      progressPct: 2,
      liveMbps: 0,
    });

    const meta = await fetchConnectionMeta(signal);
    safeEmit({
      phase: 'ping',
      progressPct: 5,
      liveMbps: 0,
      meta,
    });

    const pingRes = await runPingPhase(signal, (p) => {
      safeEmit({ ...p, meta });
    });

    const downRes = await runDownloadPhase(signal, (p) => {
      safeEmit({
        ...p,
        meta,
        pingMs: pingRes.pingMs,
        jitterMs: pingRes.jitterMs,
      });
    });

    const upRes = await runUploadPhase(signal, (p) => {
      safeEmit({
        ...p,
        meta,
        pingMs: pingRes.pingMs,
        jitterMs: pingRes.jitterMs,
        downloadMbps: downRes.downloadMbps,
        downloadPeakMbps: downRes.downloadPeakMbps,
        loadedDownloadPingMs: downRes.loadedDownloadPingMs,
      });
    });

    const result = {
      ok: true,
      id: `st-${Date.now()}`,
      timestamp: Date.now(),
      meta,
      pingMs: pingRes.pingMs,
      minPingMs: pingRes.minPingMs,
      maxPingMs: pingRes.maxPingMs,
      jitterMs: pingRes.jitterMs,
      packetLossPct: pingRes.packetLossPct,
      downloadMbps: downRes.downloadMbps,
      downloadPeakMbps: downRes.downloadPeakMbps,
      downloadBytes: downRes.downloadBytes,
      loadedDownloadPingMs: downRes.loadedDownloadPingMs ?? pingRes.pingMs,
      uploadMbps: upRes.uploadMbps,
      uploadPeakMbps: upRes.uploadPeakMbps,
      uploadBytes: upRes.uploadBytes,
      loadedUploadPingMs: upRes.loadedUploadPingMs ?? pingRes.pingMs,
      downloadSamples: downRes.samples,
      uploadSamples: upRes.samples,
    };

    safeEmit({
      phase: 'complete',
      progressPct: 100,
      liveMbps: result.downloadMbps,
      meta,
      pingMs: result.pingMs,
      jitterMs: result.jitterMs,
      downloadMbps: result.downloadMbps,
      downloadPeakMbps: result.downloadPeakMbps,
      uploadMbps: result.uploadMbps,
      uploadPeakMbps: result.uploadPeakMbps,
      loadedDownloadPingMs: result.loadedDownloadPingMs,
      loadedUploadPingMs: result.loadedUploadPingMs,
    });

    return result;
  } catch (err) {
    const cancelled = signal.aborted || String(err && err.message) === 'Cancelled';
    return {
      ok: false,
      cancelled,
      error: cancelled ? 'Speed test cancelled.' : String((err && err.message) || err),
    };
  } finally {
    if (activeRun === controller) {
      activeRun = null;
    }
  }
}

module.exports = {
  runSpeedTest,
  cancelSpeedTest,
};
