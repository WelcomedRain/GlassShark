import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Cable,
  Clock,
  Download,
  Eye,
  EyeOff,
  Film,
  Gamepad2,
  GitCommitHorizontal,
  Globe,
  HardDriveDownload,
  History,
  Layers,
  Play,
  RotateCcw,
  Server,
  Square,
  Trash2,
  Video,
  Wifi,
} from 'lucide-react';
import {
  evaluateBufferbloat,
  formatColoName,
  formatSpeedValue,
  formatTransferDuration,
  maskIpAddress,
  runBrowserSpeedTest,
  SpeedTestMeta,
  SpeedTestMode,
  SpeedTestPhase,
  SpeedTestProgress,
  SpeedTestRecord,
  SpeedTestSample,
} from '../engine/speedTestEngine';
import { NetworkDevice } from '../types/network';
import { ThemeTokens } from '../types/theme';

interface SpeedTestViewProps {
  devices: NetworkDevice[];
  tokens: ThemeTokens;
  isWindowsDesktop: boolean;
}

const HISTORY_STORAGE_KEY = 'glassshark_speedtest_history_v1';
const MAX_HISTORY_ITEMS = 40;

// Non-linear scale anchors across the 270-degree dial (-135deg to +135deg)
const GAUGE_TICKS = [
  { mbps: 0, label: '0' },
  { mbps: 10, label: '10' },
  { mbps: 25, label: '25' },
  { mbps: 50, label: '50' },
  { mbps: 100, label: '100' },
  { mbps: 250, label: '250' },
  { mbps: 500, label: '500' },
  { mbps: 1000, label: '1G' },
  { mbps: 2500, label: '2.5G' },
];

const START_ANGLE = -135;
const END_ANGLE = 135;
const SWEEP_ANGLE = END_ANGLE - START_ANGLE; // 270 deg

function mbpsToFraction(mbps: number): number {
  if (!Number.isFinite(mbps) || mbps <= 0) return 0;
  const maxMbps = GAUGE_TICKS[GAUGE_TICKS.length - 1].mbps;
  if (mbps >= maxMbps) return 1;
  const segments = GAUGE_TICKS.length - 1;
  for (let i = 0; i < segments; i++) {
    const low = GAUGE_TICKS[i].mbps;
    const high = GAUGE_TICKS[i + 1].mbps;
    if (mbps <= high) {
      const localFrac = (mbps - low) / (high - low);
      return (i + localFrac) / segments;
    }
  }
  return 1;
}

function polarToCartesian(cx: number, cy: number, radius: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + radius * Math.cos(rad),
    y: cy + radius * Math.sin(rad),
  };
}

function describeArc(
  cx: number,
  cy: number,
  radius: number,
  startDeg: number,
  endDeg: number
): string {
  const clampedEnd = Math.max(startDeg + 0.01, endDeg);
  const start = polarToCartesian(cx, cy, radius, clampedEnd);
  const end = polarToCartesian(cx, cy, radius, startDeg);
  const largeArcFlag = clampedEnd - startDeg <= 180 ? '0' : '1';
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${radius} ${radius} 0 ${largeArcFlag} 0 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

function loadHistory(): SpeedTestRecord[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item.id === 'string' && typeof item.downloadMbps === 'number')
      .slice(0, MAX_HISTORY_ITEMS);
  } catch {
    return [];
  }
}

function saveHistory(records: SpeedTestRecord[]) {
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(records.slice(0, MAX_HISTORY_ITEMS)));
  } catch {
    // ignore quota errors
  }
}

function formatRunDate(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatShortTime(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export const SpeedTestView: React.FC<SpeedTestViewProps> = ({
  devices,
  tokens,
  isWindowsDesktop,
}) => {
  const [history, setHistory] = useState<SpeedTestRecord[]>(() => loadHistory());
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);
  const [testMode, setTestMode] = useState<SpeedTestMode>('multi');
  const [phase, setPhase] = useState<SpeedTestPhase>('idle');
  const [progressPct, setProgressPct] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [showPublicIp, setShowPublicIp] = useState(false);

  // Live run telemetry
  const [liveMbps, setLiveMbps] = useState(0);
  const [liveMeta, setLiveMeta] = useState<SpeedTestMeta | null>(null);
  const [livePingMs, setLivePingMs] = useState<number | null>(null);
  const [liveJitterMs, setLiveJitterMs] = useState<number | null>(null);
  const [liveDownloadMbps, setLiveDownloadMbps] = useState<number | null>(null);
  const [liveDownloadPeak, setLiveDownloadPeak] = useState<number | null>(null);
  const [liveUploadMbps, setLiveUploadMbps] = useState<number | null>(null);
  const [liveUploadPeak, setLiveUploadPeak] = useState<number | null>(null);
  const [liveLoadedDownMs, setLiveLoadedDownMs] = useState<number | null>(null);
  const [liveLoadedUpMs, setLiveLoadedUpMs] = useState<number | null>(null);
  const [liveDownSamples, setLiveDownSamples] = useState<SpeedTestSample[]>([]);
  const [liveUpSamples, setLiveUpSamples] = useState<SpeedTestSample[]>([]);

  // Spring-damped needle display value
  const [displayMbps, setDisplayMbps] = useState(0);
  const targetMbpsRef = useRef(0);
  const displayMbpsRef = useRef(0);
  const browserAbortRef = useRef<AbortController | null>(null);

  const isRunning =
    phase === 'connecting' || phase === 'ping' || phase === 'download' || phase === 'upload';

  // Detect active local link from This PC device entry
  const localPcDevice = useMemo(
    () =>
      devices.find(
        (d) => d.id === 'dev-local-pc' || d.name.toLowerCase().includes('(this pc)')
      ) ?? null,
    [devices]
  );

  const localLinkLabel = useMemo(() => {
    if (!localPcDevice) return 'Local Network';
    const conn = localPcDevice.connectionType || 'Ethernet';
    if (localPcDevice.signalDbm !== undefined && conn.startsWith('Wi-Fi')) {
      return `${conn} (${localPcDevice.signalDbm} dBm)`;
    }
    return conn;
  }, [localPcDevice]);

  // Which completed record is currently being viewed (only when a run just finished or user clicks history)
  const inspectedRecord = useMemo<SpeedTestRecord | null>(() => {
    if (isRunning || !selectedRecordId) return null;
    return history.find((r) => r.id === selectedRecordId) ?? null;
  }, [isRunning, selectedRecordId, history]);

  // Keep needle target updated
  useEffect(() => {
    if (isRunning) {
      targetMbpsRef.current = phase === 'download' || phase === 'upload' ? liveMbps : 0;
    } else if (inspectedRecord) {
      targetMbpsRef.current = inspectedRecord.downloadMbps;
    } else {
      targetMbpsRef.current = 0;
    }
  }, [isRunning, phase, liveMbps, inspectedRecord]);

  // Smooth 60fps needle damping animation (respects prefers-reduced-motion)
  useEffect(() => {
    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion) {
      displayMbpsRef.current = targetMbpsRef.current;
      setDisplayMbps(targetMbpsRef.current);
      return;
    }

    let rafId = 0;
    const step = () => {
      const current = displayMbpsRef.current;
      const target = targetMbpsRef.current;
      const diff = target - current;
      if (Math.abs(diff) > 0.08) {
        const next = current + diff * 0.16;
        displayMbpsRef.current = next;
        setDisplayMbps(next);
      } else if (current !== target) {
        displayMbpsRef.current = target;
        setDisplayMbps(target);
      }
      rafId = window.requestAnimationFrame(step);
    };
    rafId = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  const applyProgress = useCallback((p: SpeedTestProgress) => {
    setPhase(p.phase);
    if (typeof p.progressPct === 'number') setProgressPct(p.progressPct);
    if (typeof p.liveMbps === 'number') setLiveMbps(p.liveMbps);
    if (p.meta) setLiveMeta(p.meta);
    if (typeof p.pingMs === 'number') setLivePingMs(p.pingMs);
    if (typeof p.jitterMs === 'number') setLiveJitterMs(p.jitterMs);
    if (typeof p.downloadMbps === 'number') setLiveDownloadMbps(p.downloadMbps);
    if (typeof p.downloadPeakMbps === 'number') setLiveDownloadPeak(p.downloadPeakMbps);
    if (typeof p.uploadMbps === 'number') setLiveUploadMbps(p.uploadMbps);
    if (typeof p.uploadPeakMbps === 'number') setLiveUploadPeak(p.uploadPeakMbps);
    if (typeof p.loadedDownloadPingMs === 'number') setLiveLoadedDownMs(p.loadedDownloadPingMs);
    if (typeof p.loadedUploadPingMs === 'number') setLiveLoadedUpMs(p.loadedUploadPingMs);
    if (p.sample) {
      if (p.sample.phase === 'download') {
        setLiveDownSamples((prev) => [...prev.slice(-90), p.sample!]);
      } else {
        setLiveUpSamples((prev) => [...prev.slice(-90), p.sample!]);
      }
    }
  }, []);

  // Subscribe to native Electron progress ticks when available
  useEffect(() => {
    const api = window.glasssharkDesktop;
    if (!api || typeof api.onSpeedTestProgress !== 'function') return;
    return api.onSpeedTestProgress((p) => {
      applyProgress(p);
    });
  }, [applyProgress]);

  // Cancel any in-flight test if user navigates away
  useEffect(() => {
    return () => {
      if (browserAbortRef.current) {
        browserAbortRef.current.abort();
      }
      window.glasssharkDesktop?.cancelSpeedTest?.().catch(() => {});
    };
  }, []);

  const handleStartTest = async (modeOverride?: SpeedTestMode) => {
    if (isRunning) return;
    const modeToRun: SpeedTestMode = modeOverride ?? testMode;
    setTestMode(modeToRun);
    setErrorMessage(null);
    setSelectedRecordId(null);
    setPhase('connecting');
    setProgressPct(2);
    setLiveMbps(0);
    setLivePingMs(null);
    setLiveJitterMs(null);
    setLiveDownloadMbps(null);
    setLiveDownloadPeak(null);
    setLiveUploadMbps(null);
    setLiveUploadPeak(null);
    setLiveLoadedDownMs(null);
    setLiveLoadedUpMs(null);
    setLiveDownSamples([]);
    setLiveUpSamples([]);

    const api = window.glasssharkDesktop;
    let res;
    if (api?.isDesktop && typeof api.runSpeedTest === 'function') {
      res = await api.runSpeedTest(modeToRun);
    } else {
      const controller = new AbortController();
      browserAbortRef.current = controller;
      res = await runBrowserSpeedTest(controller.signal, applyProgress, modeToRun);
      browserAbortRef.current = null;
    }

    if (res.ok && typeof res.downloadMbps === 'number' && typeof res.uploadMbps === 'number') {
      const record: SpeedTestRecord = {
        id: res.id || `st-${Date.now()}`,
        timestamp: res.timestamp || Date.now(),
        mode: res.mode ?? modeToRun,
        meta: res.meta ||
          liveMeta || {
            clientIp: '',
            isp: 'Your ISP',
            asn: '',
            city: '',
            region: '',
            country: '',
            serverColo: '',
            provider: 'Cloudflare Global Edge',
          },
        localLinkLabel,
        pingMs: res.pingMs ?? 0,
        minPingMs: res.minPingMs ?? res.pingMs ?? 0,
        maxPingMs: res.maxPingMs ?? res.pingMs ?? 0,
        jitterMs: res.jitterMs ?? 0,
        packetLossPct: res.packetLossPct ?? 0,
        downloadMbps: res.downloadMbps,
        downloadPeakMbps: res.downloadPeakMbps ?? res.downloadMbps,
        downloadBytes: res.downloadBytes ?? 0,
        loadedDownloadPingMs: res.loadedDownloadPingMs ?? res.pingMs ?? 0,
        uploadMbps: res.uploadMbps,
        uploadPeakMbps: res.uploadPeakMbps ?? res.uploadMbps,
        uploadBytes: res.uploadBytes ?? 0,
        loadedUploadPingMs: res.loadedUploadPingMs ?? res.pingMs ?? 0,
        downloadSamples: res.downloadSamples ?? [],
        uploadSamples: res.uploadSamples ?? [],
      };
      setHistory((prev) => {
        const next = [record, ...prev].slice(0, MAX_HISTORY_ITEMS);
        saveHistory(next);
        return next;
      });
      setSelectedRecordId(record.id);
      setPhase('complete');
      setProgressPct(100);
    } else if (res.cancelled) {
      setPhase('idle');
      setProgressPct(0);
    } else {
      setPhase('error');
      setErrorMessage(
        res.error || 'Unable to complete the speed test. Please verify your internet connection.'
      );
    }
  };

  const handleCancelTest = async () => {
    if (browserAbortRef.current) {
      browserAbortRef.current.abort();
      browserAbortRef.current = null;
    }
    if (window.glasssharkDesktop?.cancelSpeedTest) {
      await window.glasssharkDesktop.cancelSpeedTest().catch(() => {});
    }
    setPhase('idle');
    setProgressPct(0);
  };

  const handleDeleteRecord = (id: string) => {
    setHistory((prev) => {
      const next = prev.filter((r) => r.id !== id);
      saveHistory(next);
      return next;
    });
    if (selectedRecordId === id) {
      setSelectedRecordId(null);
    }
  };

  const handleClearHistory = () => {
    setHistory([]);
    saveHistory([]);
    setSelectedRecordId(null);
  };

  const handleExportCsv = () => {
    if (!history.length) return;
    const headers = [
      'Timestamp',
      'Mode',
      'Local Link',
      'ISP',
      'Edge Server',
      'Download Mbps',
      'Download Peak Mbps',
      'Upload Mbps',
      'Upload Peak Mbps',
      'Idle Ping ms',
      'Jitter ms',
      'Loaded Down Ping ms',
      'Loaded Up Ping ms',
    ];
    const escapeCell = (v: string | number) => {
      const s = String(v ?? '');
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const rows = history.map((r) =>
      [
        new Date(r.timestamp).toISOString(),
        r.mode === 'single' ? 'Single-Stream' : 'Multi-Stream',
        r.localLinkLabel || 'Local Network',
        r.meta.isp,
        formatColoName(r.meta.serverColo),
        r.downloadMbps,
        r.downloadPeakMbps,
        r.uploadMbps,
        r.uploadPeakMbps,
        r.pingMs,
        r.jitterMs,
        r.loadedDownloadPingMs,
        r.loadedUploadPingMs,
      ]
        .map(escapeCell)
        .join(',')
    );
    const csv = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `glassshark-speedtests-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Active metrics to display (live run takes precedence, then inspected historical record)
  const shownDownload = isRunning
    ? liveDownloadMbps
    : inspectedRecord
      ? inspectedRecord.downloadMbps
      : null;
  const shownDownloadPeak = isRunning
    ? liveDownloadPeak
    : inspectedRecord
      ? inspectedRecord.downloadPeakMbps
      : null;
  const shownUpload = isRunning
    ? liveUploadMbps
    : inspectedRecord
      ? inspectedRecord.uploadMbps
      : null;
  const shownUploadPeak = isRunning
    ? liveUploadPeak
    : inspectedRecord
      ? inspectedRecord.uploadPeakMbps
      : null;
  const shownPing = isRunning ? livePingMs : inspectedRecord ? inspectedRecord.pingMs : null;
  const shownJitter = isRunning ? liveJitterMs : inspectedRecord ? inspectedRecord.jitterMs : null;
  const shownLoadedDown = isRunning
    ? liveLoadedDownMs
    : inspectedRecord
      ? inspectedRecord.loadedDownloadPingMs
      : null;
  const shownLoadedUp = isRunning
    ? liveLoadedUpMs
    : inspectedRecord
      ? inspectedRecord.loadedUploadPingMs
      : null;
  const shownMeta = isRunning ? liveMeta : inspectedRecord?.meta ?? liveMeta;
  const shownDownSamples = isRunning
    ? liveDownSamples
    : inspectedRecord?.downloadSamples ?? [];
  const shownUpSamples = isRunning ? liveUpSamples : inspectedRecord?.uploadSamples ?? [];

  const bufferbloat = useMemo(() => {
    if (shownPing === null) return null;
    return evaluateBufferbloat(
      shownPing,
      shownLoadedDown ?? shownPing,
      shownLoadedUp ?? shownPing
    );
  }, [shownPing, shownLoadedDown, shownLoadedUp]);

  // Speedometer geometry
  const gaugeSize = 320;
  const cx = gaugeSize / 2;
  const cy = gaugeSize / 2 + 8;
  const radius = 122;
  const gaugeFraction = mbpsToFraction(displayMbps);
  const needleAngle = START_ANGLE + gaugeFraction * SWEEP_ANGLE;
  const uploadMarkerAngle =
    !isRunning && shownUpload !== null && shownUpload > 0
      ? START_ANGLE + mbpsToFraction(shownUpload) * SWEEP_ANGLE
      : null;

  const isUploadPhase = phase === 'upload';
  const arcGradientId = isUploadPhase ? 'speedArcUpload' : 'speedArcDownload';
  const formattedCenterSpeed = formatSpeedValue(displayMbps);

  const displayedMode: SpeedTestMode = isRunning
    ? testMode
    : inspectedRecord?.mode ?? testMode;

  const multiStreamSpec = isWindowsDesktop
    ? '8 down / 6 up parallel streams'
    : '6 down / 4 up parallel streams';

  const phaseHeadline =
    phase === 'connecting'
      ? 'Connecting to nearest edge server'
      : phase === 'ping'
        ? 'Measuring idle ping and jitter'
        : phase === 'download'
          ? testMode === 'single'
            ? 'Measuring single-stream download'
            : 'Measuring multi-stream download'
          : phase === 'upload'
            ? testMode === 'single'
              ? 'Measuring single-stream upload'
              : 'Measuring multi-stream upload'
            : phase === 'error'
              ? 'Test interrupted'
              : inspectedRecord
                ? phase === 'complete' && history[0]?.id === selectedRecordId
                  ? `Completed (${displayedMode === 'single' ? 'Single-Stream' : 'Multi-Stream'}) · ${formatRunDate(inspectedRecord.timestamp)}`
                  : `Saved (${displayedMode === 'single' ? 'Single-Stream' : 'Multi-Stream'}) · ${formatRunDate(inspectedRecord.timestamp)}`
                : 'Ready to measure your connection';

  // Build SVG paths for the live/recorded waveform chart
  const waveform = useMemo(() => {
    const W = 560;
    const H = 136;
    const padL = 42;
    const padR = 14;
    const padT = 14;
    const padB = 22;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;

    const allMbps = [
      ...shownDownSamples.map((s) => s.mbps),
      ...shownUpSamples.map((s) => s.mbps),
      shownDownload ?? 0,
      shownUpload ?? 0,
    ];
    const rawMax = Math.max(10, ...allMbps);
    // Clean round scale ceiling
    const ceiling =
      rawMax <= 25
        ? 25
        : rawMax <= 50
          ? 50
          : rawMax <= 100
            ? 100
            : rawMax <= 250
              ? 250
              : rawMax <= 500
                ? 500
                : rawMax <= 1000
                  ? 1000
                  : Math.ceil(rawMax / 250) * 250;

    const buildSeries = (samples: SpeedTestSample[]) => {
      if (samples.length === 0) return { line: '', area: '', lastPt: null as null | { x: number; y: number } };
      const maxT = Math.max(6.5, samples[samples.length - 1].tSec);
      const pts = samples.map((s, idx) => {
        const xFrac = samples.length === 1 ? 0 : Math.min(1, s.tSec / maxT);
        const x = padL + (samples.length > 1 ? (idx / Math.max(1, samples.length - 1)) * innerW : xFrac * innerW);
        const y = padT + innerH - (Math.min(ceiling, Math.max(0, s.mbps)) / ceiling) * innerH;
        return { x, y };
      });

      let line = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
      for (let i = 1; i < pts.length; i++) {
        const prev = pts[i - 1];
        const curr = pts[i];
        const mx = (prev.x + curr.x) / 2;
        line += ` Q ${prev.x.toFixed(1)} ${prev.y.toFixed(1)} ${mx.toFixed(1)} ${((prev.y + curr.y) / 2).toFixed(1)}`;
      }
      const last = pts[pts.length - 1];
      line += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
      const baseY = padT + innerH;
      const area = `${line} L ${last.x.toFixed(1)} ${baseY.toFixed(1)} L ${pts[0].x.toFixed(1)} ${baseY.toFixed(1)} Z`;
      return { line, area, lastPt: last };
    };

    const downPath = buildSeries(shownDownSamples);
    const upPath = buildSeries(shownUpSamples);
    const yTicks = [0, 0.5, 1].map((f) => ({
      y: padT + innerH - f * innerH,
      label: f === 0 ? '0' : ceiling * f >= 1000 ? `${(ceiling * f) / 1000}G` : `${Math.round(ceiling * f)}`,
    }));

    return { W, H, padL, padR, padT, padB, innerW, innerH, ceiling, downPath, upPath, yTicks };
  }, [shownDownSamples, shownUpSamples, shownDownload, shownUpload]);

  // Real-world readiness assessment (strictly derived from actual measured numbers)
  const readiness = useMemo(() => {
    const down = shownDownload ?? 0;
    const up = shownUpload ?? 0;
    const ping = shownPing ?? 999;
    const jitter = shownJitter ?? 999;
    const hasData = shownDownload !== null && shownUpload !== null && !isRunning;

    const streams4k = hasData ? Math.floor(down / 25) : 0;
    const gamingStatus = !hasData
      ? 'Awaiting test'
      : ping <= 25 && jitter <= 6
        ? 'Tournament Ready'
        : ping <= 45 && jitter <= 15
          ? 'Smooth & Responsive'
          : ping <= 80
            ? 'Playable · Mild Latency'
            : 'High Latency';
    const gamingPct = !hasData
      ? 0
      : Math.max(12, Math.min(100, Math.round(100 - Math.max(0, ping - 10) * 1.15 - jitter * 1.8)));

    const videoStatus = !hasData
      ? 'Awaiting test'
      : up >= 25 && ping <= 45
        ? 'Multi-Stream HD Calls'
        : up >= 8 && ping <= 75
          ? 'Clear 1080p Calls'
          : 'Standard Definition';
    const videoPct = !hasData ? 0 : Math.min(100, Math.round((up / 35) * 100));

    const streamingStatus = !hasData
      ? 'Awaiting test'
      : streams4k >= 4
        ? `Up to ${streams4k} simultaneous 4K HDR streams`
        : streams4k >= 1
          ? `${streams4k} simultaneous 4K HDR stream${streams4k > 1 ? 's' : ''}`
          : down >= 8
            ? '1080p Full HD streaming'
            : 'Standard streaming';
    const streamingPct = !hasData ? 0 : Math.min(100, Math.round((down / 150) * 100));

    return {
      hasData,
      streamingStatus,
      streamingPct,
      gamingStatus,
      gamingPct,
      videoStatus,
      videoPct,
      down10Gb: hasData ? formatTransferDuration(10, down) : '—',
      up10Gb: hasData ? formatTransferDuration(10, up) : '—',
    };
  }, [shownDownload, shownUpload, shownPing, shownJitter, isRunning]);

  // History chart scaling (last 12 runs, oldest -> newest left-to-right)
  const chartRuns = useMemo(() => [...history.slice(0, 12)].reverse(), [history]);
  const historyMaxMbps = useMemo(() => {
    const peak = chartRuns.reduce(
      (acc, r) => Math.max(acc, r.downloadMbps, r.uploadMbps),
      50
    );
    return Math.ceil(peak / 50) * 50;
  }, [chartRuns]);

  const bloatToneClasses =
    bufferbloat?.tone === 'emerald'
      ? 'text-emerald-600 dark:text-emerald-400'
      : bufferbloat?.tone === 'sky'
        ? 'text-sky-600 dark:text-sky-400'
        : bufferbloat?.tone === 'amber'
          ? 'text-amber-600 dark:text-amber-400'
          : 'text-red-600 dark:text-red-400';

  return (
    <div className="space-y-5">
      {/* Top Section Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Internet Speed Test</h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Throughput, idle latency, jitter, and loaded bufferbloat via Cloudflare Global Edge
            {isWindowsDesktop ? ' · Native Desktop Engine' : ' · Live Browser Engine'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {selectedRecordId && !isRunning && (
            <button
              type="button"
              onClick={() => {
                setSelectedRecordId(null);
                setPhase('idle');
                setProgressPct(0);
              }}
              className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap ${tokens.border} hover:bg-slate-100 dark:hover:bg-white/5`}
            >
              <RotateCcw className="h-3.5 w-3.5 text-slate-500" />
              Reset Meter
            </button>
          )}
          {isRunning ? (
            <button
              type="button"
              onClick={handleCancelTest}
              className="inline-flex items-center gap-2 rounded-md bg-red-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-red-500 whitespace-nowrap"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              Stop Test
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => handleStartTest('multi')}
                className="inline-flex items-center gap-2 rounded-md bg-sky-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-sky-500 whitespace-nowrap"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                Multi-Stream Test
              </button>
              <button
                type="button"
                onClick={() => handleStartTest('single')}
                className={`inline-flex items-center gap-2 rounded-md border px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${tokens.border} ${
                  tokens.isDark
                    ? 'text-slate-100 hover:bg-white/[0.06]'
                    : 'text-slate-800 hover:bg-slate-100'
                }`}
              >
                <Play className="h-3.5 w-3.5 text-sky-500 fill-sky-500" />
                Single-Stream Test
              </button>
            </>
          )}
        </div>
      </div>

      {/* Always-Visible Side-by-Side Test Mode Reference */}
      <div
        className={`grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x rounded-xl border overflow-hidden ${tokens.surface} ${tokens.divider}`}
      >
        {/* Multi-Stream (Default) */}
        <div
          className={`px-4 py-3.5 transition-colors ${
            displayedMode === 'multi' && (isRunning || inspectedRecord)
              ? 'bg-sky-500/[0.04]'
              : ''
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Layers className="h-3.5 w-3.5 shrink-0 text-sky-500" />
              <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Multi-Stream
              </span>
              <span className="font-mono text-[11px] text-sky-600 dark:text-sky-400">
                Default · {multiStreamSpec}
              </span>
            </div>
            {(isRunning ? testMode === 'multi' : inspectedRecord && displayedMode === 'multi') && (
              <span className="font-mono text-[11px] font-medium text-sky-600 dark:text-sky-400 shrink-0">
                {isRunning ? 'Running' : 'Showing'}
              </span>
            )}
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
            Opens parallel continuous HTTPS transfers and excludes TCP warm-up to fully saturate your connection. Shows the maximum total speed your PC, router, and ISP line can deliver across simultaneous downloads and uploads.
          </p>
        </div>

        {/* Single-Stream */}
        <div
          className={`px-4 py-3.5 transition-colors ${
            displayedMode === 'single' && (isRunning || inspectedRecord)
              ? 'bg-sky-500/[0.04]'
              : ''
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0 text-slate-500 dark:text-slate-400" />
              <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Single-Stream
              </span>
              <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                1 down / 1 up stream
              </span>
            </div>
            {(isRunning ? testMode === 'single' : inspectedRecord && displayedMode === 'single') && (
              <span className="font-mono text-[11px] font-medium text-sky-600 dark:text-sky-400 shrink-0">
                {isRunning ? 'Running' : 'Showing'}
              </span>
            )}
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
            Uses one continuous HTTPS connection end-to-end. Shows what a single file download, cloud backup, or video stream actually achieves—and exposes latency limits or per-connection ISP throttling.
          </p>
        </div>
      </div>

      {errorMessage && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-500/30 bg-red-500/[0.08] px-4 py-3 text-xs text-red-700 dark:text-red-300">
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={() => handleStartTest(testMode)}
            className="rounded-md bg-red-600 px-3 py-1.5 font-medium text-white hover:bg-red-500 whitespace-nowrap"
          >
            Retry Test
          </button>
        </div>
      )}

      {/* Primary Hero Split: Precision Speedometer & Live Waveform (Left) + Connection & Real-World Capability (Right) */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-stretch">
        {/* Left Main Instrument Panel */}
        <section
          className={`lg:col-span-7 flex flex-col justify-between rounded-xl border p-5 sm:p-6 ${tokens.surface}`}
        >
          {/* Phase Stepper Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {phaseHeadline}
            </div>
            <div className="flex items-center gap-2 text-[11px] font-medium text-slate-400 dark:text-slate-500">
              {(
                [
                  { id: 'ping', label: 'Ping' },
                  { id: 'download', label: 'Download' },
                  { id: 'upload', label: 'Upload' },
                ] as const
              ).map((step, i) => {
                const stepOrder = { idle: -1, error: -1, connecting: 0, ping: 0, download: 1, upload: 2, complete: 3 };
                const currentIdx = stepOrder[phase];
                const isActive = phase === step.id;
                const isDone = currentIdx > i;
                return (
                  <React.Fragment key={step.id}>
                    {i > 0 && <span aria-hidden="true">·</span>}
                    <span
                      className={
                        isActive
                          ? step.id === 'upload'
                            ? 'text-violet-500 dark:text-violet-400 font-semibold'
                            : 'text-sky-600 dark:text-sky-400 font-semibold'
                          : isDone
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : ''
                      }
                    >
                      {step.label}
                    </span>
                  </React.Fragment>
                );
              })}
            </div>
          </div>

          {/* Radial Precision Speedometer */}
          <div className="relative mx-auto my-2 flex w-full max-w-[340px] flex-col items-center">
            <svg
              viewBox={`0 0 ${gaugeSize} ${gaugeSize - 26}`}
              className="w-full max-w-[320px] select-none overflow-visible"
              role="img"
              aria-label={`Speedometer showing ${formattedCenterSpeed.value} ${formattedCenterSpeed.unit}`}
            >
              <defs>
                <linearGradient id="speedArcDownload" x1="0%" y1="100%" x2="100%" y2="0%">
                  <stop offset="0%" stopColor="#0284C7" />
                  <stop offset="55%" stopColor="#0EA5E9" />
                  <stop offset="100%" stopColor="#22D3EE" />
                </linearGradient>
                <linearGradient id="speedArcUpload" x1="0%" y1="100%" x2="100%" y2="0%">
                  <stop offset="0%" stopColor="#7C3AED" />
                  <stop offset="60%" stopColor="#A855F7" />
                  <stop offset="100%" stopColor="#F59E0B" />
                </linearGradient>
                <filter id="arcGlow" x="-20%" y="-20%" width="140%" height="140%">
                  <feGaussianBlur stdDeviation="4" result="blur" />
                  <feMerge>
                    <feMergeNode in="blur" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
              </defs>

              {/* Outer subtle decorative track ring */}
              <path
                d={describeArc(cx, cy, radius + 12, START_ANGLE, END_ANGLE)}
                fill="none"
                stroke={tokens.isDark ? 'rgba(148,163,184,0.12)' : 'rgba(15,23,42,0.08)'}
                strokeWidth="1.25"
              />

              {/* Background Gauge Track */}
              <path
                d={describeArc(cx, cy, radius, START_ANGLE, END_ANGLE)}
                fill="none"
                stroke={tokens.isDark ? 'rgba(148,163,184,0.16)' : 'rgba(15,23,42,0.09)'}
                strokeWidth="14"
                strokeLinecap="round"
              />

              {/* Active Luminous Progress Arc */}
              {gaugeFraction > 0.002 && (
                <path
                  d={describeArc(cx, cy, radius, START_ANGLE, needleAngle)}
                  fill="none"
                  stroke={`url(#${arcGradientId})`}
                  strokeWidth="14"
                  strokeLinecap="round"
                  filter={tokens.isDark ? 'url(#arcGlow)' : undefined}
                />
              )}

              {/* Minor graduation ticks between major labels */}
              {Array.from({ length: 33 }, (_, i) => {
                const frac = i / 32;
                const deg = START_ANGLE + frac * SWEEP_ANGLE;
                const isMajor = i % 4 === 0;
                const outer = polarToCartesian(cx, cy, radius - 14, deg);
                const inner = polarToCartesian(cx, cy, radius - (isMajor ? 24 : 19), deg);
                const lit = frac <= gaugeFraction + 0.005;
                return (
                  <line
                    key={i}
                    x1={outer.x}
                    y1={outer.y}
                    x2={inner.x}
                    y2={inner.y}
                    stroke={
                      lit
                        ? isUploadPhase
                          ? '#A855F7'
                          : '#0EA5E9'
                        : tokens.isDark
                          ? 'rgba(148,163,184,0.32)'
                          : 'rgba(100,116,139,0.35)'
                    }
                    strokeWidth={isMajor ? 1.8 : 1}
                    strokeLinecap="round"
                  />
                );
              })}

              {/* Major Scale Labels */}
              {GAUGE_TICKS.map((tick, idx) => {
                const frac = idx / (GAUGE_TICKS.length - 1);
                const deg = START_ANGLE + frac * SWEEP_ANGLE;
                const pos = polarToCartesian(cx, cy, radius - 37, deg);
                return (
                  <text
                    key={tick.label}
                    x={pos.x}
                    y={pos.y + 3}
                    textAnchor="middle"
                    className="font-mono text-[10px] font-medium"
                    fill={tokens.isDark ? '#94A3B8' : '#64748B'}
                  >
                    {tick.label}
                  </text>
                );
              })}

              {/* Secondary Upload Reference Marker on outer ring when resting */}
              {uploadMarkerAngle !== null && (() => {
                const pt = polarToCartesian(cx, cy, radius + 12, uploadMarkerAngle);
                return (
                  <g>
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r="4.5"
                      fill="#A855F7"
                      stroke={tokens.isDark ? '#0F1522' : '#FFFFFF'}
                      strokeWidth="1.5"
                    />
                  </g>
                );
              })()}

              {/* Precision Tapered Needle */}
              <g transform={`rotate(${needleAngle} ${cx} ${cy})`}>
                <polygon
                  points={`${cx - 3.2},${cy + 14} ${cx + 3.2},${cy + 14} ${cx + 1.1},${cy - radius + 18} ${cx - 1.1},${cy - radius + 18}`}
                  fill={isUploadPhase ? '#A855F7' : '#0EA5E9'}
                />
                <circle
                  cx={cx}
                  cy={cy}
                  r="8"
                  fill={tokens.isDark ? '#1E293B' : '#FFFFFF'}
                  stroke={isUploadPhase ? '#A855F7' : '#0EA5E9'}
                  strokeWidth="3"
                />
                <circle cx={cx} cy={cy} r="2.5" fill={isUploadPhase ? '#A855F7' : '#0EA5E9'} />
              </g>
            </svg>

            {/* Center Digital Readout positioned cleanly in the lower opening of the 270° arc */}
            <div className="-mt-16 flex flex-col items-center text-center">
              <div className="flex items-baseline gap-1.5">
                <span className="font-mono text-4xl sm:text-5xl font-bold tracking-tight tabular-nums">
                  {formattedCenterSpeed.value}
                </span>
                <span className="font-mono text-sm font-semibold text-slate-500 dark:text-slate-400">
                  {formattedCenterSpeed.unit}
                </span>
              </div>
              <div className="mt-1 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                {isRunning ? (
                  <span className="font-mono tabular-nums">
                    {phase === 'upload' ? 'Upload' : phase === 'download' ? 'Download' : 'Latency'} ·{' '}
                    {progressPct}%
                  </span>
                ) : shownUpload !== null ? (
                  <span className="inline-flex items-center gap-3 font-mono tabular-nums">
                    <span className="text-sky-600 dark:text-sky-400">
                      Down {shownDownload?.toFixed(1)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="text-violet-600 dark:text-violet-400">
                      Up {shownUpload.toFixed(1)} Mbps
                    </span>
                  </span>
                ) : (
                  <span>Choose Multi-Stream or Single-Stream above to measure</span>
                )}
              </div>
            </div>
          </div>

          {/* Slim Linear Progress Bar while active */}
          <div className="mt-4 h-1 w-full overflow-hidden rounded-full bg-slate-200/80 dark:bg-white/[0.08]">
            <div
              className={`h-full transition-all duration-150 ${
                isUploadPhase
                  ? 'bg-gradient-to-r from-violet-500 to-amber-500'
                  : 'bg-gradient-to-r from-sky-500 to-cyan-400'
              }`}
              style={{ width: `${isRunning ? Math.max(3, progressPct) : inspectedRecord ? 100 : 0}%` }}
            />
          </div>

          {/* Live / Recorded Dual-Series Throughput Waveform */}
          <div className="mt-5">
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <span className="font-medium text-slate-600 dark:text-slate-300">
                Throughput Stability Curve
              </span>
              <div className="flex items-center gap-4 text-[11px] text-slate-500 dark:text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block h-2 w-2 rounded-xs bg-sky-500" />
                  Download
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block h-2 w-2 rounded-xs bg-violet-500" />
                  Upload
                </span>
              </div>
            </div>

            <div className={`rounded-lg border px-2 py-1.5 ${tokens.surfaceSubtle}`}>
              <svg
                viewBox={`0 0 ${waveform.W} ${waveform.H}`}
                className="h-32 w-full overflow-visible"
                role="img"
                aria-label="Download and upload speed stability curve"
              >
                <defs>
                  <linearGradient id="waveDownFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#0EA5E9" stopOpacity="0.30" />
                    <stop offset="100%" stopColor="#0EA5E9" stopOpacity="0.01" />
                  </linearGradient>
                  <linearGradient id="waveUpFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#A855F7" stopOpacity="0.26" />
                    <stop offset="100%" stopColor="#A855F7" stopOpacity="0.01" />
                  </linearGradient>
                </defs>

                {/* Horizontal Gridlines */}
                {waveform.yTicks.map((t) => (
                  <g key={t.label}>
                    <line
                      x1={waveform.padL}
                      y1={t.y}
                      x2={waveform.W - waveform.padR}
                      y2={t.y}
                      stroke={tokens.graphColors.grid}
                      strokeDasharray={t.label === '0' ? undefined : '3 3'}
                    />
                    <text
                      x={waveform.padL - 8}
                      y={t.y + 3.5}
                      textAnchor="end"
                      className="font-mono text-[10px]"
                      fill={tokens.graphColors.label}
                    >
                      {t.label}
                    </text>
                  </g>
                ))}

                {/* Empty Baseline Hint */}
                {shownDownSamples.length === 0 && shownUpSamples.length === 0 && (
                  <text
                    x={waveform.padL + waveform.innerW / 2}
                    y={waveform.padT + waveform.innerH / 2 + 4}
                    textAnchor="middle"
                    className="text-xs"
                    fill={tokens.graphColors.label}
                  >
                    Real-time Mbps curve will plot here during the speed test
                  </text>
                )}

                {/* Download Area + Stroke */}
                {waveform.downPath.area && (
                  <>
                    <path d={waveform.downPath.area} fill="url(#waveDownFill)" />
                    <path
                      d={waveform.downPath.line}
                      fill="none"
                      stroke="#0EA5E9"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </>
                )}

                {/* Upload Area + Stroke */}
                {waveform.upPath.area && (
                  <>
                    <path d={waveform.upPath.area} fill="url(#waveUpFill)" />
                    <path
                      d={waveform.upPath.line}
                      fill="none"
                      stroke="#A855F7"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </>
                )}

                {/* Live Endpoint Dot */}
                {isRunning && phase === 'download' && waveform.downPath.lastPt && (
                  <circle
                    cx={waveform.downPath.lastPt.x}
                    cy={waveform.downPath.lastPt.y}
                    r="4"
                    fill="#22D3EE"
                    stroke={tokens.isDark ? '#0A0F1A' : '#FFFFFF'}
                    strokeWidth="2"
                  />
                )}
                {isRunning && phase === 'upload' && waveform.upPath.lastPt && (
                  <circle
                    cx={waveform.upPath.lastPt.x}
                    cy={waveform.upPath.lastPt.y}
                    r="4"
                    fill="#C084FC"
                    stroke={tokens.isDark ? '#0A0F1A' : '#FFFFFF'}
                    strokeWidth="2"
                  />
                )}

                {/* X-Axis Caption */}
                <text
                  x={waveform.padL}
                  y={waveform.H - 4}
                  className="font-mono text-[10px]"
                  fill={tokens.graphColors.label}
                >
                  0s
                </text>
                <text
                  x={waveform.W - waveform.padR}
                  y={waveform.H - 4}
                  textAnchor="end"
                  className="font-mono text-[10px]"
                  fill={tokens.graphColors.label}
                >
                  Steady-state window (Mbps)
                </text>
              </svg>
            </div>
          </div>
        </section>

        {/* Right Column: Connection Details & Real-World Capability Readiness */}
        <aside className="lg:col-span-5 flex flex-col gap-5">
          {/* Connection & Server Context */}
          <div className={`rounded-xl border p-5 ${tokens.surface}`}>
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Connection &amp; Test Server</h3>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                {shownMeta?.provider || 'Cloudflare Global Edge'}
              </span>
            </div>

            <dl className={`mt-4 divide-y text-xs ${tokens.divider}`}>
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="flex items-center gap-2 text-slate-500 dark:text-slate-400">
                  <Globe className="h-3.5 w-3.5 shrink-0" />
                  Internet Provider
                </dt>
                <dd className="font-medium text-right truncate">
                  {shownMeta?.isp || 'Detected on test'}
                  {shownMeta?.asn ? (
                    <span className="ml-1.5 font-mono text-[11px] text-slate-400">
                      {shownMeta.asn}
                    </span>
                  ) : null}
                </dd>
              </div>

              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="flex items-center gap-2 text-slate-500 dark:text-slate-400">
                  <Server className="h-3.5 w-3.5 shrink-0" />
                  Edge Test Node
                </dt>
                <dd className="font-medium text-right truncate">
                  {shownMeta?.serverColo
                    ? formatColoName(shownMeta.serverColo)
                    : 'Auto-selected nearest edge'}
                </dd>
              </div>

              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="flex items-center gap-2 text-slate-500 dark:text-slate-400">
                  <Layers className="h-3.5 w-3.5 shrink-0" />
                  Test Mode
                </dt>
                <dd className="font-medium text-right">
                  {displayedMode === 'single'
                    ? 'Single-Stream (1 down / 1 up)'
                    : `Multi-Stream (${isWindowsDesktop ? '8 down / 6 up' : '6 down / 4 up'})`}
                </dd>
              </div>

              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="flex items-center gap-2 text-slate-500 dark:text-slate-400">
                  {localLinkLabel.startsWith('Wi-Fi') ? (
                    <Wifi className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <Cable className="h-3.5 w-3.5 shrink-0" />
                  )}
                  Local Interface
                </dt>
                <dd className="font-medium text-right">
                  {inspectedRecord?.localLinkLabel || localLinkLabel}
                </dd>
              </div>

              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="flex items-center gap-2 text-slate-500 dark:text-slate-400">
                  <Activity className="h-3.5 w-3.5 shrink-0" />
                  Public IP
                </dt>
                <dd className="flex items-center gap-2 font-mono tabular-nums">
                  <span>
                    {shownMeta?.clientIp
                      ? showPublicIp
                        ? shownMeta.clientIp
                        : maskIpAddress(shownMeta.clientIp)
                      : '—'}
                  </span>
                  {shownMeta?.clientIp && (
                    <button
                      type="button"
                      onClick={() => setShowPublicIp((v) => !v)}
                      className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
                      title={showPublicIp ? 'Mask public IP' : 'Reveal public IP'}
                      aria-label={showPublicIp ? 'Mask public IP' : 'Reveal public IP'}
                    >
                      {showPublicIp ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  )}
                </dd>
              </div>
            </dl>
          </div>

          {/* Real-World Connection Readiness */}
          <div className={`flex-1 rounded-xl border p-5 ${tokens.surface}`}>
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Real-World Performance</h3>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Derived from measured speed &amp; latency
              </span>
            </div>

            <div className="mt-4 space-y-4">
              {/* 4K Streaming */}
              <div>
                <div className="flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-2 font-medium">
                    <Film className="h-3.5 w-3.5 text-sky-500" />
                    4K HDR Streaming
                  </span>
                  <span className="text-slate-600 dark:text-slate-300">
                    {readiness.streamingStatus}
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80 dark:bg-white/[0.08]">
                  <div
                    className="h-full rounded-full bg-sky-500 transition-all duration-300"
                    style={{ width: `${readiness.streamingPct}%` }}
                  />
                </div>
              </div>

              {/* Gaming & Cloud Play */}
              <div>
                <div className="flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-2 font-medium">
                    <Gamepad2 className="h-3.5 w-3.5 text-emerald-500" />
                    Online &amp; Cloud Gaming
                  </span>
                  <span className="text-slate-600 dark:text-slate-300">
                    {readiness.gamingStatus}
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80 dark:bg-white/[0.08]">
                  <div
                    className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                    style={{ width: `${readiness.gamingPct}%` }}
                  />
                </div>
              </div>

              {/* Video Calls */}
              <div>
                <div className="flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-2 font-medium">
                    <Video className="h-3.5 w-3.5 text-violet-500" />
                    HD Video Conferencing
                  </span>
                  <span className="text-slate-600 dark:text-slate-300">
                    {readiness.videoStatus}
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80 dark:bg-white/[0.08]">
                  <div
                    className="h-full rounded-full bg-violet-500 transition-all duration-300"
                    style={{ width: `${readiness.videoPct}%` }}
                  />
                </div>
              </div>

              {/* Concrete 10 GB Transfer Estimate */}
              <div className={`mt-2 flex items-center justify-between border-t pt-3.5 text-xs ${tokens.border}`}>
                <span className="inline-flex items-center gap-2 font-medium text-slate-600 dark:text-slate-300">
                  <HardDriveDownload className="h-3.5 w-3.5 text-slate-400" />
                  10 GB File Transfer
                </span>
                <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                  {readiness.down10Gb} down <span className="text-slate-400">·</span>{' '}
                  {readiness.up10Gb} up
                </span>
              </div>
            </div>
          </div>
        </aside>
      </div>

      {/* 4-Column Structured Telemetry Strip */}
      <div
        className={`grid grid-cols-1 divide-y sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x rounded-xl border ${tokens.surface} ${tokens.divider}`}
      >
        {/* Download */}
        <div className="p-4 sm:p-5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <ArrowDown className="h-3.5 w-3.5 text-sky-500" />
              Download
            </span>
            {shownDownloadPeak !== null && (
              <span className="font-mono tabular-nums">Peak {shownDownloadPeak.toFixed(1)}</span>
            )}
          </div>
          <div className="mt-2 flex items-baseline gap-1.5">
            <span className="font-mono text-2xl font-bold tabular-nums">
              {shownDownload !== null ? shownDownload.toFixed(1) : '—'}
            </span>
            <span className="font-mono text-xs text-slate-500 dark:text-slate-400">Mbps</span>
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            {shownDownload !== null
              ? `${(shownDownload / 8).toFixed(1)} MB/s sustained`
              : testMode === 'single'
                ? '1 continuous HTTPS stream'
                : isWindowsDesktop
                  ? '8 parallel HTTPS streams'
                  : '6 parallel HTTPS streams'}
          </div>
        </div>

        {/* Upload */}
        <div className="p-4 sm:p-5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <ArrowUp className="h-3.5 w-3.5 text-violet-500" />
              Upload
            </span>
            {shownUploadPeak !== null && (
              <span className="font-mono tabular-nums">Peak {shownUploadPeak.toFixed(1)}</span>
            )}
          </div>
          <div className="mt-2 flex items-baseline gap-1.5">
            <span className="font-mono text-2xl font-bold tabular-nums">
              {shownUpload !== null ? shownUpload.toFixed(1) : '—'}
            </span>
            <span className="font-mono text-xs text-slate-500 dark:text-slate-400">Mbps</span>
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            {shownUpload !== null
              ? `${(shownUpload / 8).toFixed(1)} MB/s sustained`
              : testMode === 'single'
                ? '1 continuous upload stream'
                : isWindowsDesktop
                  ? '6 parallel upload streams'
                  : '4 parallel upload streams'}
          </div>
        </div>

        {/* Idle Ping & Jitter */}
        <div className="p-4 sm:p-5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <Clock className="h-3.5 w-3.5 text-emerald-500" />
              Ping &amp; Jitter
            </span>
            {inspectedRecord && !isRunning && (
              <span className="font-mono tabular-nums">
                {inspectedRecord.minPingMs.toFixed(0)}–{inspectedRecord.maxPingMs.toFixed(0)} ms
              </span>
            )}
          </div>
          <div className="mt-2 flex items-baseline gap-3">
            <span className="font-mono text-2xl font-bold tabular-nums">
              {shownPing !== null ? shownPing.toFixed(1) : '—'}
              <span className="ml-1 text-xs font-normal text-slate-500 dark:text-slate-400">ms</span>
            </span>
            <span className="font-mono text-sm text-slate-500 dark:text-slate-400 tabular-nums">
              ±{shownJitter !== null ? shownJitter.toFixed(1) : '—'} ms
            </span>
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            Median idle RTT · Variance jitter
          </div>
        </div>

        {/* Loaded Latency / Bufferbloat */}
        <div className="p-4 sm:p-5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span className="font-medium">Loaded Latency</span>
            {bufferbloat && (
              <span className={`font-semibold ${bloatToneClasses}`}>
                {bufferbloat.grade} · {bufferbloat.label}
              </span>
            )}
          </div>
          <div className="mt-2 flex items-baseline gap-3 font-mono tabular-nums">
            <span className="text-2xl font-bold">
              {shownLoadedDown !== null ? `${Math.round(shownLoadedDown)}` : '—'}
              <span className="ml-0.5 text-xs font-normal text-slate-500">ms</span>
            </span>
            <span className="text-slate-400">/</span>
            <span className="text-lg font-semibold text-slate-600 dark:text-slate-300">
              {shownLoadedUp !== null ? `${Math.round(shownLoadedUp)}` : '—'}
              <span className="ml-0.5 text-xs font-normal text-slate-500">ms</span>
            </span>
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            Down load / Up load responsiveness
          </div>
        </div>
      </div>

      {/* Persistent Run History & Visual Trend Comparison */}
      <section className={`rounded-xl border ${tokens.surface}`}>
        <div className={`flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3.5 ${tokens.border}`}>
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-slate-400" />
            <h3 className="text-sm font-semibold">Speed Test History</h3>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              · {history.length} saved {history.length === 1 ? 'run' : 'runs'}
            </span>
          </div>

          {history.length > 0 && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleExportCsv}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${tokens.border} hover:bg-slate-100 dark:hover:bg-white/5`}
              >
                <Download className="h-3.5 w-3.5 text-slate-500" />
                Export CSV
              </button>
              <button
                type="button"
                onClick={handleClearHistory}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium text-slate-500 transition-colors whitespace-nowrap ${tokens.border} hover:text-red-600 dark:hover:text-red-400`}
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear
              </button>
            </div>
          )}
        </div>

        {history.length === 0 ? (
          <div className="px-5 py-10 text-center">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
              No speed tests recorded yet
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Run your first test to benchmark Download, Upload, Ping, Jitter, and Loaded Latency over time.
            </p>
            <button
              type="button"
              onClick={() => handleStartTest('multi')}
              disabled={isRunning}
              className="mt-4 inline-flex items-center gap-2 rounded-md bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              Run Multi-Stream Test
            </button>
          </div>
        ) : (
          <div className="p-5 space-y-5">
            {/* Visual Grouped Bar Comparison across recent runs */}
            {chartRuns.length >= 2 && (
              <div>
                <div className="mb-2 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                  <span>Recent Runs Comparison (click any bar to inspect)</span>
                  <span className="font-mono tabular-nums">Scale: 0 – {historyMaxMbps} Mbps</span>
                </div>
                <div
                  className={`grid gap-2 rounded-lg border p-3.5 ${tokens.surfaceSubtle}`}
                  style={{
                    gridTemplateColumns: `repeat(${chartRuns.length}, minmax(0, 1fr))`,
                  }}
                >
                  {chartRuns.map((run) => {
                    const downPct = Math.max(4, Math.round((run.downloadMbps / historyMaxMbps) * 100));
                    const upPct = Math.max(4, Math.round((run.uploadMbps / historyMaxMbps) * 100));
                    const isSelected = inspectedRecord?.id === run.id && !isRunning;
                    return (
                      <button
                        key={run.id}
                        type="button"
                        onClick={() => setSelectedRecordId(run.id)}
                        className={`group flex flex-col items-center rounded-md p-1.5 transition-colors ${
                          isSelected
                            ? 'bg-sky-500/12 ring-1 ring-sky-500/40'
                            : 'hover:bg-slate-200/50 dark:hover:bg-white/[0.04]'
                        }`}
                        title={`${formatRunDate(run.timestamp)} · ${run.mode === 'single' ? 'Single-Stream' : 'Multi-Stream'} · Down ${run.downloadMbps} Mbps · Up ${run.uploadMbps} Mbps · Ping ${run.pingMs} ms`}
                      >
                        <div className="flex h-24 w-full items-end justify-center gap-1">
                          <div
                            className="w-2.5 sm:w-3 rounded-t bg-sky-500/90 transition-opacity group-hover:opacity-100"
                            style={{ height: `${downPct}%` }}
                          />
                          <div
                            className="w-2.5 sm:w-3 rounded-t bg-violet-500/85 transition-opacity group-hover:opacity-100"
                            style={{ height: `${upPct}%` }}
                          />
                        </div>
                        <span className="mt-1.5 font-mono text-[10px] text-slate-500 dark:text-slate-400 tabular-nums truncate max-w-full">
                          {formatShortTime(run.timestamp)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* High-Density Run Log Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className={`border-b text-[11px] font-medium text-slate-500 dark:text-slate-400 ${tokens.border}`}>
                    <th className="py-2 pr-3">Date &amp; Time</th>
                    <th className="py-2 px-3">Mode</th>
                    <th className="py-2 px-3">Interface</th>
                    <th className="py-2 px-3">Edge Server</th>
                    <th className="py-2 px-3 text-right">Download</th>
                    <th className="py-2 px-3 text-right">Upload</th>
                    <th className="py-2 px-3 text-right">Ping</th>
                    <th className="py-2 px-3 text-right">Jitter</th>
                    <th className="py-2 px-3 text-right">Load Grade</th>
                    <th className="py-2 pl-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className={`divide-y ${tokens.divider}`}>
                  {history.map((run) => {
                    const grade = evaluateBufferbloat(
                      run.pingMs,
                      run.loadedDownloadPingMs,
                      run.loadedUploadPingMs
                    );
                    const active = inspectedRecord?.id === run.id && !isRunning;
                    return (
                      <tr
                        key={run.id}
                        onClick={() => setSelectedRecordId(run.id)}
                        className={`cursor-pointer transition-colors ${
                          active ? 'bg-sky-500/[0.08]' : tokens.rowHover
                        }`}
                      >
                        <td className="py-2.5 pr-3 font-mono tabular-nums whitespace-nowrap">
                          {formatRunDate(run.timestamp)}
                        </td>
                        <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {run.mode === 'single' ? 'Single' : 'Multi'}
                        </td>
                        <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {run.localLinkLabel || 'Local Network'}
                        </td>
                        <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {formatColoName(run.meta.serverColo)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-semibold text-sky-600 dark:text-sky-400 tabular-nums whitespace-nowrap">
                          {run.downloadMbps.toFixed(1)} Mbps
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-semibold text-violet-600 dark:text-violet-400 tabular-nums whitespace-nowrap">
                          {run.uploadMbps.toFixed(1)} Mbps
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                          {run.pingMs.toFixed(1)} ms
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                          ±{run.jitterMs.toFixed(1)} ms
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-semibold tabular-nums whitespace-nowrap">
                          <span
                            className={
                              grade.tone === 'emerald'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : grade.tone === 'sky'
                                  ? 'text-sky-600 dark:text-sky-400'
                                  : grade.tone === 'amber'
                                    ? 'text-amber-600 dark:text-amber-400'
                                    : 'text-red-600 dark:text-red-400'
                            }
                          >
                            {grade.grade}
                          </span>
                        </td>
                        <td
                          className="py-2.5 pl-3 text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() => handleDeleteRecord(run.id)}
                            className="rounded p-1 text-slate-400 hover:bg-slate-200/70 hover:text-red-600 dark:hover:bg-white/10 dark:hover:text-red-400"
                            title="Delete test record"
                            aria-label="Delete test record"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
