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
  Globe,
  HardDriveDownload,
  History,
  Layers,
  Monitor,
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
  SingleStreamSummary,
  SpeedTestMeta,
  SpeedTestPhase,
  SpeedTestProgress,
  SpeedTestRecord,
  SpeedTestSample,
} from '../engine/speedTestEngine';
import { beginTestWindow } from '../engine/speedTestWindows';
import { NetworkDevice } from '../types/network';
import { ThemeTokens } from '../types/theme';

interface SpeedTestViewProps {
  devices: NetworkDevice[];
  tokens: ThemeTokens;
  isWindowsDesktop: boolean;
  isFocusMode?: boolean;
  /**
   * Something to stand beside the test. When given, it takes the left two
   * thirds and the meter, connection and readiness boxes stack in the right
   * third next to it.
   */
  leftPanel?: React.ReactNode;
}

const HISTORY_STORAGE_KEY = 'glassshark_speedtest_history_v1';
const MAX_HISTORY_ITEMS = 40;

// Non-linear scale anchors across the 240-degree dial (-120deg to +120deg)
// 240deg opens the bottom cleanly so the large digital readout never clips onto the arc tips.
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

const START_ANGLE = -120;
const END_ANGLE = 120;
const SWEEP_ANGLE = END_ANGLE - START_ANGLE; // 240 deg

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
  isFocusMode = false,
  leftPanel,
}) => {
  const inRail = !!leftPanel && !isFocusMode;
  const [history, setHistory] = useState<SpeedTestRecord[]>(() => loadHistory());
  // The last result stays up until another test replaces it, including across
  // visits to other pages, so there is always something to compare against.
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(
    () => loadHistory()[0]?.id ?? null
  );
  const [activeStage, setActiveStage] = useState<'single' | 'multi'>('single');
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
  const [liveSingleResult, setLiveSingleResult] = useState<SingleStreamSummary | null>(null);
  const [liveDownSamples, setLiveDownSamples] = useState<SpeedTestSample[]>([]);
  const [liveUpSamples, setLiveUpSamples] = useState<SpeedTestSample[]>([]);

  // Spring-damped needle display value
  const [displayMbps, setDisplayMbps] = useState(0);
  const targetMbpsRef = useRef(0);
  const displayMbpsRef = useRef(0);
  const browserAbortRef = useRef<AbortController | null>(null);
  const runCancelledRef = useRef(false);
  const activeStageRef = useRef<'single' | 'multi'>('single');

  // Responsive full-width container measurement for Throughput Stability Curve
  const curveContainerRef = useRef<HTMLDivElement | null>(null);
  const [curveWidth, setCurveWidth] = useState(640);

  useEffect(() => {
    const el = curveContainerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const next = Math.max(260, Math.floor(el.clientWidth - 16));
      setCurveWidth((prev) => (Math.abs(prev - next) >= 2 ? next : prev));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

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

  // Which completed record is currently being viewed
  const inspectedRecord = useMemo<SpeedTestRecord | null>(() => {
    if (isRunning || !selectedRecordId) return null;
    return history.find((r) => r.id === selectedRecordId) ?? null;
  }, [isRunning, selectedRecordId, history]);

  // Keep needle target updated
  // Smooth needle damping animation — runs ONLY while actively testing or settling, 0% CPU when idle
  useEffect(() => {
    const targetVal = isRunning
      ? phase === 'download' || phase === 'upload'
        ? liveMbps
        : 0
      : inspectedRecord
        ? inspectedRecord.downloadMbps
        : 0;
    targetMbpsRef.current = targetVal;

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion) {
      displayMbpsRef.current = targetVal;
      setDisplayMbps(targetVal);
      return;
    }

    if (!isRunning && Math.abs(targetVal - displayMbpsRef.current) <= 0.08) {
      if (displayMbpsRef.current !== targetVal) {
        displayMbpsRef.current = targetVal;
        setDisplayMbps(targetVal);
      }
      return;
    }

    let rafId = 0;
    let active = true;
    const step = () => {
      if (!active) return;
      const current = displayMbpsRef.current;
      const target = targetMbpsRef.current;
      const diff = target - current;
      if (Math.abs(diff) > 0.08) {
        const next = current + diff * 0.16;
        displayMbpsRef.current = next;
        setDisplayMbps(next);
        rafId = window.requestAnimationFrame(step);
      } else {
        if (current !== target) {
          displayMbpsRef.current = target;
          setDisplayMbps(target);
        }
        if (isRunning) {
          rafId = window.requestAnimationFrame(step);
        }
      }
    };
    rafId = window.requestAnimationFrame(step);
    return () => {
      active = false;
      window.cancelAnimationFrame(rafId);
    };
  }, [isRunning, phase, liveMbps, inspectedRecord]);

  const applyProgress = useCallback((p: SpeedTestProgress) => {
    if (runCancelledRef.current) return;
    const stage = activeStageRef.current;

    // Ignore intermediate 'complete' event from Stage 1 so the UI transitions seamlessly into Stage 2
    if (stage === 'single' && p.phase === 'complete') {
      return;
    }

    // During Stage 2 (Multi-Stream), keep the phase clean while re-connecting/pinging
    if (stage === 'multi' && (p.phase === 'connecting' || p.phase === 'ping')) {
      setPhase('download');
      setProgressPct((prev) => Math.max(prev, 50));
      return;
    }

    setPhase(p.phase);

    if (typeof p.progressPct === 'number') {
      const mappedPct =
        stage === 'single'
          ? Math.min(48, Math.round(p.progressPct * 0.48))
          : Math.min(99, Math.round(50 + p.progressPct * 0.49));
      setProgressPct(mappedPct);
    }

    if (typeof p.liveMbps === 'number') setLiveMbps(p.liveMbps);
    if (p.meta) setLiveMeta(p.meta);
    if (stage === 'single' && typeof p.pingMs === 'number') setLivePingMs(p.pingMs);
    if (stage === 'single' && typeof p.jitterMs === 'number') setLiveJitterMs(p.jitterMs);

    if (typeof p.downloadMbps === 'number') setLiveDownloadMbps(p.downloadMbps);
    if (typeof p.downloadPeakMbps === 'number') setLiveDownloadPeak(p.downloadPeakMbps);
    if (typeof p.uploadMbps === 'number') setLiveUploadMbps(p.uploadMbps);
    if (typeof p.uploadPeakMbps === 'number') setLiveUploadPeak(p.uploadPeakMbps);
    if (typeof p.loadedDownloadPingMs === 'number') setLiveLoadedDownMs(p.loadedDownloadPingMs);
    if (typeof p.loadedUploadPingMs === 'number') setLiveLoadedUpMs(p.loadedUploadPingMs);

    if (p.sample) {
      const taggedSample: SpeedTestSample = { ...p.sample, stage };
      if (p.sample.phase === 'download') {
        setLiveDownSamples((prev) => [...prev.slice(-140), taggedSample]);
      } else {
        setLiveUpSamples((prev) => [...prev.slice(-140), taggedSample]);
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
      runCancelledRef.current = true;
      if (browserAbortRef.current) {
        browserAbortRef.current.abort();
      }
      window.glasssharkDesktop?.cancelSpeedTest?.().catch(() => {});
    };
  }, []);

  const runStageEngine = async (stageMode: 'single' | 'multi') => {
    const api = window.glasssharkDesktop;
    if (api?.isDesktop && typeof api.runSpeedTest === 'function') {
      return api.runSpeedTest(stageMode);
    }
    const controller = new AbortController();
    browserAbortRef.current = controller;
    const res = await runBrowserSpeedTest(controller.signal, applyProgress, stageMode);
    browserAbortRef.current = null;
    return res;
  };

  const handleStartTest = async () => {
    if (isRunning) return;
    const endWindow = beginTestWindow();
    try {
      await runFullTest();
    } finally {
      endWindow();
    }
  };

  const runFullTest = async () => {
    runCancelledRef.current = false;
    activeStageRef.current = 'single';
    setActiveStage('single');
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
    setLiveSingleResult(null);
    setLiveDownSamples([]);
    setLiveUpSamples([]);

    // STAGE 1: Single-Stream (1 down / 1 up)
    const singleRes = await runStageEngine('single');

    if (runCancelledRef.current || singleRes.cancelled) {
      setPhase('idle');
      setProgressPct(0);
      return;
    }

    if (!singleRes.ok || typeof singleRes.downloadMbps !== 'number' || typeof singleRes.uploadMbps !== 'number') {
      setPhase('error');
      setErrorMessage(
        singleRes.error || 'Unable to complete the single-stream stage. Please verify your internet connection.'
      );
      return;
    }

    // Dock Single-Stream results smoothly into the upper-left corner
    const singleSummary: SingleStreamSummary = {
      downloadMbps: singleRes.downloadMbps,
      downloadPeakMbps: singleRes.downloadPeakMbps ?? singleRes.downloadMbps,
      uploadMbps: singleRes.uploadMbps,
      uploadPeakMbps: singleRes.uploadPeakMbps ?? singleRes.uploadMbps,
      pingMs: singleRes.pingMs,
      jitterMs: singleRes.jitterMs,
    };
    setLiveSingleResult(singleSummary);

    const stage1DownSamples: SpeedTestSample[] = (singleRes.downloadSamples ?? []).map((s) => ({
      ...s,
      stage: 'single',
    }));
    const stage1UpSamples: SpeedTestSample[] = (singleRes.uploadSamples ?? []).map((s) => ({
      ...s,
      stage: 'single',
    }));
    setLiveDownSamples(stage1DownSamples);
    setLiveUpSamples(stage1UpSamples);

    // STAGE 2: Multi-Stream (8 down / 6 up on desktop, 6/4 on browser)
    activeStageRef.current = 'multi';
    setActiveStage('multi');
    setPhase('download');
    setProgressPct(50);

    const multiRes = await runStageEngine('multi');

    if (runCancelledRef.current || multiRes.cancelled) {
      setPhase('idle');
      setProgressPct(0);
      return;
    }

    if (multiRes.ok && typeof multiRes.downloadMbps === 'number' && typeof multiRes.uploadMbps === 'number') {
      const stage2DownSamples: SpeedTestSample[] = (multiRes.downloadSamples ?? []).map((s) => ({
        ...s,
        stage: 'multi',
      }));
      const stage2UpSamples: SpeedTestSample[] = (multiRes.uploadSamples ?? []).map((s) => ({
        ...s,
        stage: 'multi',
      }));

      const record: SpeedTestRecord = {
        id: multiRes.id || `st-${Date.now()}`,
        timestamp: multiRes.timestamp || Date.now(),
        mode: 'combined',
        meta: multiRes.meta ||
          singleRes.meta ||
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
        pingMs: singleRes.pingMs ?? multiRes.pingMs ?? 0,
        minPingMs: singleRes.minPingMs ?? multiRes.minPingMs ?? singleRes.pingMs ?? 0,
        maxPingMs: singleRes.maxPingMs ?? multiRes.maxPingMs ?? singleRes.pingMs ?? 0,
        jitterMs: singleRes.jitterMs ?? multiRes.jitterMs ?? 0,
        packetLossPct: singleRes.packetLossPct ?? multiRes.packetLossPct ?? 0,
        downloadMbps: multiRes.downloadMbps,
        downloadPeakMbps: multiRes.downloadPeakMbps ?? multiRes.downloadMbps,
        downloadBytes: (singleRes.downloadBytes ?? 0) + (multiRes.downloadBytes ?? 0),
        loadedDownloadPingMs: multiRes.loadedDownloadPingMs ?? multiRes.pingMs ?? 0,
        uploadMbps: multiRes.uploadMbps,
        uploadPeakMbps: multiRes.uploadPeakMbps ?? multiRes.uploadMbps,
        uploadBytes: (singleRes.uploadBytes ?? 0) + (multiRes.uploadBytes ?? 0),
        loadedUploadPingMs: multiRes.loadedUploadPingMs ?? multiRes.pingMs ?? 0,
        downloadSamples: [...stage1DownSamples, ...stage2DownSamples],
        uploadSamples: [...stage1UpSamples, ...stage2UpSamples],
        singleStream: singleSummary,
      };
      setHistory((prev) => {
        const next = [record, ...prev].slice(0, MAX_HISTORY_ITEMS);
        saveHistory(next);
        return next;
      });
      setSelectedRecordId(record.id);
      setPhase('complete');
      setProgressPct(100);
    } else {
      setPhase('error');
      setErrorMessage(
        multiRes.error || 'Unable to complete the multi-stream stage. Please verify your internet connection.'
      );
    }
  };

  const handleCancelTest = async () => {
    runCancelledRef.current = true;
    if (browserAbortRef.current) {
      browserAbortRef.current.abort();
      browserAbortRef.current = null;
    }
    if (window.glasssharkDesktop?.cancelSpeedTest) {
      await window.glasssharkDesktop.cancelSpeedTest().catch(() => {});
    }
    setPhase('idle');
    setProgressPct(0);
    setLiveSingleResult(null);
    setSelectedRecordId(history[0]?.id ?? null);
  };

  const handleResetMeter = () => {
    setSelectedRecordId(null);
    setLiveSingleResult(null);
    setLiveDownSamples([]);
    setLiveUpSamples([]);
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
      'Single-Stream Download Mbps',
      'Single-Stream Upload Mbps',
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
        r.mode === 'combined' ? 'Full (Single + Multi)' : r.mode === 'single' ? 'Single-Stream' : 'Multi-Stream',
        r.localLinkLabel || 'Local Network',
        r.meta.isp,
        formatColoName(r.meta.serverColo),
        r.downloadMbps,
        r.downloadPeakMbps,
        r.uploadMbps,
        r.uploadPeakMbps,
        r.singleStream ? r.singleStream.downloadMbps : r.mode === 'single' ? r.downloadMbps : '',
        r.singleStream ? r.singleStream.uploadMbps : r.mode === 'single' ? r.uploadMbps : '',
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

  // Docked Single-Stream summary (visible once Stage 1 completes, or when inspecting a combined history record)
  const dockedSingle: SingleStreamSummary | null = isRunning
    ? liveSingleResult
    : inspectedRecord?.singleStream ?? null;

  // What to compare against: the last result while a test runs, and otherwise
  // whichever run came before the one on show.
  const previousRecord: SpeedTestRecord | null = isRunning
    ? (history[0] ?? null)
    : inspectedRecord
      ? (history[history.indexOf(inspectedRecord) + 1] ?? null)
      : null;

  const isIdle = !isRunning && !inspectedRecord && phase !== 'error';

  const bufferbloat = useMemo(() => {
    if (shownPing === null) return null;
    return evaluateBufferbloat(
      shownPing,
      shownLoadedDown ?? shownPing,
      shownLoadedUp ?? shownPing
    );
  }, [shownPing, shownLoadedDown, shownLoadedUp]);

  // Hero 240-degree speedometer geometry
  const gaugeSize = 320;
  const cx = gaugeSize / 2;
  const cy = 148;
  const radius = 118;
  const gaugeFraction = mbpsToFraction(displayMbps);
  const needleAngle = START_ANGLE + gaugeFraction * SWEEP_ANGLE;
  const uploadMarkerAngle =
    !isRunning && shownUpload !== null && shownUpload > 0
      ? START_ANGLE + mbpsToFraction(shownUpload) * SWEEP_ANGLE
      : null;

  const isUploadPhase = phase === 'upload';
  const arcGradientId = isUploadPhase ? 'speedArcUpload' : 'speedArcDownload';
  const formattedCenterSpeed = formatSpeedValue(displayMbps);

  const multiStreamSpec = isWindowsDesktop ? '8 down / 6 up' : '6 down / 4 up';

  // Mode pill text above the stationary Hero Meter
  const heroModeLabel = isRunning
    ? phase === 'connecting' || phase === 'ping'
      ? 'Measuring Latency'
      : activeStage === 'single'
        ? phase === 'upload'
          ? 'Single-Stream · 1 Up'
          : 'Single-Stream · 1 Down'
        : phase === 'upload'
          ? `Multi-Stream · ${isWindowsDesktop ? '6' : '4'} Parallel Up`
          : `Multi-Stream · ${isWindowsDesktop ? '8' : '6'} Parallel Down`
    : inspectedRecord
      ? inspectedRecord.mode === 'single'
        ? 'Single-Stream'
        : inRail
          ? 'Multi-Stream'
          : `Multi-Stream (${multiStreamSpec})`
      : 'Full Diagnostic · Single → Multi';

  const isViewingLatestRecord = Boolean(
    inspectedRecord && (!history[0] || history[0].id === inspectedRecord.id)
  );

  // Stepper states: 1. Ping -> 2. Single-Stream -> 3. Multi-Stream
  const pingStepState: 'pending' | 'active' | 'done' =
    isRunning
      ? activeStage === 'single' && (phase === 'connecting' || phase === 'ping')
        ? 'active'
        : 'done'
      : inspectedRecord
        ? 'done'
        : 'pending';

  const singleStepState: 'pending' | 'active' | 'done' =
    isRunning
      ? activeStage === 'single' && (phase === 'download' || phase === 'upload')
        ? 'active'
        : activeStage === 'multi'
          ? 'done'
          : 'pending'
      : inspectedRecord
        ? 'done'
        : 'pending';

  const multiStepState: 'pending' | 'active' | 'done' =
    isRunning
      ? activeStage === 'multi'
        ? 'active'
        : 'pending'
      : inspectedRecord && inspectedRecord.mode !== 'single'
        ? 'done'
        : 'pending';

  // Build full-width edge-to-edge SVG paths for the Throughput Stability Curve
  const waveform = useMemo(() => {
    const W = curveWidth;
    const H = 144;
    const padL = 44;
    const padR = 14;
    const padT = 16;
    const padB = 24;
    const innerW = Math.max(120, W - padL - padR);
    const innerH = H - padT - padB;

    const allMbps = [
      ...shownDownSamples.map((s) => s.mbps),
      ...shownUpSamples.map((s) => s.mbps),
      shownDownload ?? 0,
      shownUpload ?? 0,
      dockedSingle?.downloadMbps ?? 0,
      dockedSingle?.uploadMbps ?? 0,
    ];
    const rawMax = Math.max(10, ...allMbps);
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

    // Detect if we have phased Single -> Multi samples to draw a stage divider
    const hasSingleSamples = shownDownSamples.some((s) => s.stage === 'single');
    const hasMultiSamples = shownDownSamples.some((s) => s.stage === 'multi');
    const isPhased = hasSingleSamples && (hasMultiSamples || (isRunning && activeStage === 'multi'));

    const singleDownCount = shownDownSamples.filter((s) => s.stage === 'single').length;
    const multiDownCount = shownDownSamples.filter((s) => s.stage === 'multi').length;
    const splitFrac = isPhased
      ? Math.min(0.65, Math.max(0.32, singleDownCount / Math.max(singleDownCount + Math.max(multiDownCount, singleDownCount), 2)))
      : null;

    const buildSeries = (samples: SpeedTestSample[]) => {
      if (samples.length === 0) {
        return { line: '', area: '', lastPt: null as null | { x: number; y: number } };
      }

      const pts = samples.map((s, idx) => {
        let xFrac: number;
        if (splitFrac !== null && (s.stage === 'single' || s.stage === 'multi')) {
          const singleArr = samples.filter((it) => it.stage === 'single');
          const multiArr = samples.filter((it) => it.stage === 'multi');
          if (s.stage === 'single') {
            const localIdx = singleArr.indexOf(s);
            xFrac = singleArr.length <= 1 ? 0 : (localIdx / (singleArr.length - 1)) * splitFrac;
          } else {
            const localIdx = multiArr.indexOf(s);
            const localDenom = Math.max(1, multiArr.length - 1);
            xFrac = splitFrac + (localIdx / localDenom) * (1 - splitFrac);
          }
        } else {
          xFrac = samples.length === 1 ? 0 : idx / (samples.length - 1);
        }

        const x = padL + xFrac * innerW;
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
      label:
        f === 0
          ? '0'
          : ceiling * f >= 1000
            ? `${Number(((ceiling * f) / 1000).toFixed(1))}G`
            : `${Math.round(ceiling * f)}`,
    }));

    const splitX = splitFrac !== null ? padL + splitFrac * innerW : null;

    return { W, H, padL, padR, padT, padB, innerW, innerH, ceiling, downPath, upPath, yTicks, splitX };
  }, [curveWidth, shownDownSamples, shownUpSamples, shownDownload, shownUpload, dockedSingle, isRunning, activeStage]);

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
      singleDown10Gb: hasData && dockedSingle ? formatTransferDuration(10, dockedSingle.downloadMbps) : null,
    };
  }, [shownDownload, shownUpload, shownPing, shownJitter, isRunning, dockedSingle]);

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

  const singleDownEfficiency =
    dockedSingle && shownDownload && shownDownload > 0 && !isRunning
      ? Math.min(100, Math.round((dockedSingle.downloadMbps / shownDownload) * 100))
      : null;

  const singleUpEfficiency =
    dockedSingle && shownUpload && shownUpload > 0 && !isRunning
      ? Math.min(100, Math.round((dockedSingle.uploadMbps / shownUpload) * 100))
      : null;

  // Compact icon-sized 240° mini-meter math for upper-left docked Single-Stream card
  const miniCx = 60;
  const miniCy = 56;
  const miniR = 42;
  const miniFrac = mbpsToFraction(dockedSingle?.downloadMbps ?? 0);
  const miniAngle = START_ANGLE + miniFrac * SWEEP_ANGLE;
  const miniUpPt =
    dockedSingle && dockedSingle.uploadMbps > 0
      ? polarToCartesian(
          miniCx,
          miniCy,
          miniR + 6,
          START_ANGLE + mbpsToFraction(dockedSingle.uploadMbps) * SWEEP_ANGLE
        )
      : null;

  return (
    <div className={isFocusMode ? 'flex flex-1 min-h-0 h-full flex-col overflow-y-auto p-3' : 'space-y-5'}>
      {/* Clean Minimalist Section Header */}
      {!isFocusMode && !inRail && (
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Internet Speed Test</h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Sequential single-stream &amp; multi-stream throughput, latency, jitter, and bufferbloat · Cloudflare Global Edge
            {isWindowsDesktop ? ' · Native Desktop Engine' : ' · Live Browser Engine'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isRunning && (selectedRecordId || phase === 'error') && (
            <>
              <button
                type="button"
                onClick={handleResetMeter}
                className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${tokens.border} hover:bg-slate-100 dark:hover:bg-white/5`}
              >
                <RotateCcw className="h-3.5 w-3.5 text-slate-500" />
                Reset
              </button>
              <button
                type="button"
                onClick={handleStartTest}
                className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-sky-500 whitespace-nowrap"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                Test Again
              </button>
            </>
          )}
          {isRunning && (
            <button
              type="button"
              onClick={handleCancelTest}
              className="inline-flex items-center gap-2 rounded-md bg-red-600 px-4 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-red-500 whitespace-nowrap"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              Stop Test
            </button>
          )}
        </div>
      </div>
      )}

      {errorMessage && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-500/30 bg-red-500/[0.08] px-4 py-3 text-xs text-red-700 dark:text-red-300">
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={handleStartTest}
            className="rounded-md bg-red-600 px-3 py-1.5 font-medium text-white hover:bg-red-500 whitespace-nowrap"
          >
            Retry Test
          </button>
        </div>
      )}

      {/* Primary Hero Split: Wider Instrument Panel (8 cols) + Connection & Readiness Sidebar (4 cols) */}
      <div
        className={
          isFocusMode
            ? 'flex flex-1 flex-col min-h-0'
            : 'grid grid-cols-1 gap-5 lg:grid-cols-12 items-stretch'
        }
      >
        {inRail && <div className="min-w-0 lg:col-span-8 lg:row-span-2">{leftPanel}</div>}

        {/* Left Main Instrument Panel */}
        <section
          className={`relative ${
            isFocusMode ? 'flex-1' : inRail ? 'lg:col-span-4' : 'lg:col-span-8'
          } flex flex-col justify-between rounded-xl border p-4 sm:p-5 ${tokens.surface}`}
        >
          {inRail && (
            <div className="mb-2 flex min-h-[26px] items-center justify-between gap-2">
              <h3
                className="text-sm font-semibold"
                title="Sequential single-stream and multi-stream throughput, latency, jitter and bufferbloat, against Cloudflare's nearest edge"
              >
                Internet Speed Test
              </h3>
              <div className="flex items-center gap-1.5">
                {!isRunning && (selectedRecordId || phase === 'error') && (
                  <>
                    <button
                      type="button"
                      onClick={handleResetMeter}
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition-colors whitespace-nowrap ${tokens.border} hover:bg-slate-100 dark:hover:bg-white/5`}
                    >
                      <RotateCcw className="h-3 w-3 text-slate-500" />
                      Reset
                    </button>
                    <button
                      type="button"
                      onClick={handleStartTest}
                      className="inline-flex items-center gap-1 rounded-md bg-sky-600 px-2 py-1 text-xs font-semibold text-white transition-colors hover:bg-sky-500 whitespace-nowrap"
                    >
                      <Play className="h-3 w-3 fill-current" />
                      Test Again
                    </button>
                  </>
                )}
                {isRunning && (
                  <button
                    type="button"
                    onClick={handleCancelTest}
                    className="inline-flex items-center gap-1 rounded-md bg-red-600 px-2 py-1 text-xs font-semibold text-white transition-colors hover:bg-red-500 whitespace-nowrap"
                  >
                    <Square className="h-3 w-3 fill-current" />
                    Stop Test
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Top Bar: Focus replaces 3-step caption with Run Test / Stop button in upper-right */}
          <div className="flex flex-wrap items-center justify-between gap-2 min-h-[24px]">
            {!inRail && (
            <div
              className={`text-xs font-medium text-slate-500 dark:text-slate-400 transition-opacity duration-200 ${
                isIdle ? 'opacity-100' : 'opacity-0 pointer-events-none select-none'
              }`}
            >
              Ready to test your connection
            </div>
            )}
            {isFocusMode ? (
              <div className="ml-auto flex items-center gap-2">
                {isRunning ? (
                  <button
                    type="button"
                    onClick={handleCancelTest}
                    className="inline-flex items-center gap-1.5 rounded-md bg-red-600 px-3 py-1 text-xs font-semibold text-white transition-colors hover:bg-red-500 whitespace-nowrap"
                  >
                    <Square className="h-3 w-3 fill-current" />
                    Stop Test
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleStartTest}
                    className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1 text-xs font-semibold text-white transition-colors hover:bg-sky-500 whitespace-nowrap"
                  >
                    <Play className="h-3 w-3 fill-current" />
                    Run Test
                  </button>
                )}
              </div>
            ) : (
            <div className={`${inRail ? 'mx-auto' : 'ml-auto'} flex items-center gap-2 text-xs font-medium`}>
              <span
                className={
                  pingStepState === 'done'
                    ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                    : pingStepState === 'active'
                      ? 'text-sky-600 dark:text-sky-400 font-semibold'
                      : 'text-slate-400 dark:text-slate-500'
                }
              >
                1. Ping
              </span>
              <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">→</span>
              <span
                className={
                  singleStepState === 'done'
                    ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                    : singleStepState === 'active'
                      ? isUploadPhase
                        ? 'text-violet-600 dark:text-violet-400 font-semibold'
                        : 'text-sky-600 dark:text-sky-400 font-semibold'
                      : 'text-slate-400 dark:text-slate-500'
                }
              >
                2. Single-Stream
              </span>
              <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">→</span>
              <span
                className={
                  multiStepState === 'done'
                    ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                    : multiStepState === 'active'
                      ? isUploadPhase
                        ? 'text-violet-600 dark:text-violet-400 font-semibold'
                        : 'text-sky-600 dark:text-sky-400 font-semibold'
                      : 'text-slate-400 dark:text-slate-500'
                }
              >
                3. Multi-Stream
              </span>
            </div>
            )}
          </div>

          {/* Upper-Left Docked Compact Single-Stream Box (glides into upper-left corner without shifting Hero Meter) */}
          <div className={inRail ? 'relative mt-2 [container-type:inline-size]' : 'contents'}>
          <div
            aria-hidden={!dockedSingle}
            className={`${
              inRail
                ? 'absolute left-0 top-0 w-[100px] px-2 py-2 duration-700'
                : 'sm:absolute sm:top-5 sm:left-5 w-full sm:w-[146px] px-3 py-3 duration-500'
            } z-10 rounded-xl border flex flex-col items-center text-center backdrop-blur-xs transition-all ease-out ${tokens.surfaceSubtle} ${
              dockedSingle
                ? `${inRail ? '' : 'mt-3 sm:mt-0'} opacity-100 translate-x-0 translate-y-0 scale-100 shadow-xs`
                : inRail
                  ? // Waiting on the main dial, so it lifts off it toward the corner.
                    'opacity-0 translate-x-32 translate-y-10 scale-125 pointer-events-none'
                  : 'max-h-0 overflow-hidden border-0 py-0 my-0 sm:max-h-none sm:overflow-visible sm:py-3 opacity-0 translate-x-10 translate-y-10 scale-90 pointer-events-none'
            }`}
          >
            <span className="text-xs font-semibold leading-tight">Single-Stream</span>
            <span className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
              1 connection
            </span>

            {/* Icon-sized 240° mini-meter */}
            <svg
              viewBox="0 0 120 88"
              className={`${inRail ? 'mt-1 w-[68px]' : 'mt-2 w-[78px]'} select-none overflow-visible`}
              role="img"
              aria-label={
                dockedSingle
                  ? `Single-stream download ${dockedSingle.downloadMbps.toFixed(1)} Mbps`
                  : 'Single-stream gauge'
              }
            >
              <path
                d={describeArc(miniCx, miniCy, miniR, START_ANGLE, END_ANGLE)}
                fill="none"
                stroke={tokens.isDark ? 'rgba(148,163,184,0.18)' : 'rgba(15,23,42,0.10)'}
                strokeWidth="8"
                strokeLinecap="round"
              />
              {miniFrac > 0.002 && (
                <path
                  d={describeArc(miniCx, miniCy, miniR, START_ANGLE, miniAngle)}
                  fill="none"
                  stroke="url(#speedArcDownload)"
                  strokeWidth="8"
                  strokeLinecap="round"
                />
              )}
              {miniUpPt && (
                <circle
                  cx={miniUpPt.x}
                  cy={miniUpPt.y}
                  r="3"
                  fill="#A855F7"
                  stroke={tokens.isDark ? '#0F1522' : '#FFFFFF'}
                  strokeWidth="1.25"
                />
              )}
              <g transform={`rotate(${miniAngle} ${miniCx} ${miniCy})`}>
                <polygon
                  points={`${miniCx - 1.8},${miniCy + 6} ${miniCx + 1.8},${miniCy + 6} ${miniCx + 0.7},${miniCy - miniR + 9} ${miniCx - 0.7},${miniCy - miniR + 9}`}
                  fill="#0EA5E9"
                />
                <circle
                  cx={miniCx}
                  cy={miniCy}
                  r="4"
                  fill={tokens.isDark ? '#1E293B' : '#FFFFFF'}
                  stroke="#0EA5E9"
                  strokeWidth="2"
                />
              </g>
            </svg>

            {/* Big, easy-to-read Single-Stream details */}
            <div className="-mt-1 flex items-baseline gap-1">
              <span className={`font-mono ${inRail ? 'text-xl' : 'text-2xl'} font-bold tracking-tight tabular-nums`}>
                {dockedSingle ? dockedSingle.downloadMbps.toFixed(1) : '0.0'}
              </span>
            </div>
            <span className="-mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
              Mbps
            </span>

            <div className={`mt-2 w-full border-t pt-2 space-y-1 font-mono text-xs tabular-nums ${tokens.border}`}>
              <div className="flex items-center justify-between">
                <span className="font-semibold text-sky-600 dark:text-sky-400">{inRail ? '↓' : '↓ Down'}</span>
                <span className="font-semibold">
                  {dockedSingle ? dockedSingle.downloadMbps.toFixed(1) : '—'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="font-semibold text-violet-600 dark:text-violet-400">{inRail ? '↑' : '↑ Up'}</span>
                <span className="font-semibold">
                  {dockedSingle ? dockedSingle.uploadMbps.toFixed(1) : '—'}
                </span>
              </div>
            </div>
          </div>

          {/* Stationary Centered Hero Meter Stage (position never shifts across states) */}
          <div
            className={`${inRail ? 'mb-2 transition-[padding] duration-700 ease-out' : 'my-4'} flex flex-col items-center justify-center min-h-[305px]`}
            // The dial stays put wherever the docked box fits beside it, and
            // yields only as much as it must in a narrower window.
            style={inRail ? { paddingLeft: dockedSingle ? 'clamp(0px, calc(472px - 100cqw), 108px)' : '0px' } : undefined}
          >
            <div className="relative flex flex-col items-center">
              {/* Mode Pill */}
              <div
                className={`mb-1 inline-flex items-center gap-1.5 rounded-full border px-3 py-0.5 ${inRail ? 'whitespace-nowrap text-[11px]' : 'text-xs'} font-medium text-slate-600 dark:text-slate-300 ${tokens.surfaceSubtle}`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    isUploadPhase ? 'bg-violet-500' : 'bg-sky-500'
                  }`}
                />
                <span>{heroModeLabel}</span>
              </div>

              {/* 240° Radial Precision Speedometer */}
              <div className="relative flex items-center justify-center">
                <svg
                  viewBox={`0 0 ${gaugeSize} 246`}
                  className={`${inRail ? 'w-[264px] max-w-full' : 'w-[280px] sm:w-[308px]'} select-none overflow-visible`}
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
                    d={describeArc(cx, cy, radius + 11, START_ANGLE, END_ANGLE)}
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
                  {!isIdle && gaugeFraction > 0.002 && (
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
                    const lit = !isIdle && frac <= gaugeFraction + 0.005;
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
                    const pos = polarToCartesian(cx, cy, radius - 38, deg);
                    return (
                      <text
                        key={tick.label}
                        x={pos.x}
                        y={pos.y + 3.5}
                        textAnchor="middle"
                        className="font-mono text-[11px] font-medium"
                        fill={tokens.isDark ? '#94A3B8' : '#64748B'}
                      >
                        {tick.label}
                      </text>
                    );
                  })}

                  {/* Secondary Upload Reference Marker on outer ring when resting */}
                  {uploadMarkerAngle !== null && (() => {
                    const pt = polarToCartesian(cx, cy, radius + 11, uploadMarkerAngle);
                    return (
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r="4.5"
                        fill="#A855F7"
                        stroke={tokens.isDark ? '#0F1522' : '#FFFFFF'}
                        strokeWidth="1.5"
                      />
                    );
                  })()}

                  {/* Precision Tapered Needle (hidden while Idle so Start Test button owns the center) */}
                  {!isIdle && (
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
                  )}
                </svg>

                {/* Centered Start Test Button (Expanded Idle only; Focus uses upper-right Run Test button) */}
                {isIdle && !isFocusMode && (
                  <button
                    type="button"
                    onClick={handleStartTest}
                    className={`group absolute -translate-y-1/2 flex ${inRail ? 'top-[127px] h-[76px] w-[76px]' : 'top-[148px] h-24 w-24'} flex-col items-center justify-center rounded-full bg-sky-600 text-white shadow-lg ring-4 ring-sky-500/20 transition-all hover:bg-sky-500 hover:ring-sky-500/35 active:scale-95 cursor-pointer`}
                    aria-label="Start Speed Test"
                  >
                    <span className={`${inRail ? 'text-base' : 'text-lg'} font-bold tracking-wide leading-tight`}>Start</span>
                    <span className={`${inRail ? 'text-base' : 'text-lg'} font-bold tracking-wide leading-tight`}>Test</span>
                  </button>
                )}
              </div>

              {/* Large Non-Clipping Digital Readout cleanly below the 240° arc tips */}
              <div className="-mt-2 flex flex-col items-center text-center min-h-[82px]">
                {isIdle ? (
                  <p className="mt-2 max-w-[290px] text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                    Runs <strong className="font-semibold text-slate-700 dark:text-slate-200">Single-Stream</strong> (1 connection) first, then{' '}
                    <strong className="font-semibold text-slate-700 dark:text-slate-200">Multi-Stream</strong> ({multiStreamSpec}) automatically.
                  </p>
                ) : (
                  <>
                    <div className="flex items-baseline gap-2">
                      <span className={`font-mono text-5xl ${inRail ? '' : 'sm:text-6xl'} font-bold tracking-tight tabular-nums`}>
                        {formattedCenterSpeed.value}
                      </span>
                      <span className="font-mono text-base font-semibold text-slate-500 dark:text-slate-400">
                        {formattedCenterSpeed.unit}
                      </span>
                    </div>
                    <div className="mt-1.5 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      {isRunning ? (
                        <span className="font-mono tabular-nums">
                          {activeStage === 'single' ? 'Stage 1/2' : 'Stage 2/2'} ·{' '}
                          {phase === 'upload'
                            ? 'Upload'
                            : phase === 'download'
                              ? 'Download'
                              : 'Latency'}{' '}
                          · {progressPct}%
                        </span>
                      ) : shownUpload !== null ? (
                        <span className="inline-flex items-center gap-3 font-mono tabular-nums">
                          <span className="font-medium text-sky-600 dark:text-sky-400">
                            ↓ {shownDownload?.toFixed(1)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-medium text-violet-600 dark:text-violet-400">
                            ↑ {shownUpload.toFixed(1)} Mbps
                          </span>
                        </span>
                      ) : (
                        <span>Test interrupted</span>
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>

          </div>

          {!isFocusMode && ((!isRunning && inspectedRecord) || previousRecord) && (
            <div className="mb-3 space-y-1.5">
              {!isRunning && inspectedRecord && (
                <div className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-xs ${tokens.surfaceSubtle}`}>
                  <span className="min-w-0 truncate font-medium">
                    {isViewingLatestRecord ? 'Latest test' : 'Selected test'}{' '}
                    <span className="font-normal text-slate-500 dark:text-slate-400">
                      · {formatRunDate(inspectedRecord.timestamp)}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-3 font-mono font-semibold tabular-nums">
                    <span>
                      <span className="text-sky-600 dark:text-sky-400">↓</span> {inspectedRecord.downloadMbps.toFixed(1)}
                    </span>
                    <span>
                      <span className="text-violet-600 dark:text-violet-400">↑</span> {inspectedRecord.uploadMbps.toFixed(1)}
                    </span>
                    <span className="font-sans text-[10px] font-medium text-slate-500 dark:text-slate-400">
                      Multi-Stream
                    </span>
                  </span>
                </div>
              )}
              {previousRecord && (
                <div className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-xs ${tokens.surfaceSubtle}`}>
                  <span className="min-w-0 truncate font-medium">
                    Previous{' '}
                    <span className="font-normal text-slate-500 dark:text-slate-400">
                      · {formatRunDate(previousRecord.timestamp)}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-3 font-mono font-semibold tabular-nums">
                    <span>
                      <span className="text-sky-600 dark:text-sky-400">↓</span> {previousRecord.downloadMbps.toFixed(1)}
                    </span>
                    <span>
                      <span className="text-violet-600 dark:text-violet-400">↑</span> {previousRecord.uploadMbps.toFixed(1)}
                    </span>
                    <span className="font-sans text-[10px] font-medium text-slate-500 dark:text-slate-400">
                      Multi-Stream
                    </span>
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Slim Linear Progress Bar */}
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80 dark:bg-white/[0.08]">
            <div
              className={`h-full transition-all duration-150 ${
                isUploadPhase
                  ? 'bg-gradient-to-r from-violet-500 to-amber-500'
                  : 'bg-gradient-to-r from-sky-500 to-cyan-400'
              }`}
              style={{ width: `${isRunning ? Math.max(3, progressPct) : inspectedRecord ? 100 : 0}%` }}
            />
          </div>

          {/* Full-Width Edge-to-Edge Dual-Series Throughput Stability Curve */}
          <div className="mt-5">
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <div className="flex items-center gap-2">
                <span className="font-medium text-slate-600 dark:text-slate-300">
                  Throughput Stability Curve
                </span>
                {waveform.splitX !== null && !inRail && (
                  <span className="text-[11px] text-slate-400 dark:text-slate-500">
                    · Single → Multi ramp
                  </span>
                )}
              </div>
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

            <div
              ref={curveContainerRef}
              className={`w-full rounded-lg border px-2 py-1.5 border-slate-400/70 bg-white dark:border-white/20 dark:bg-[#05080f]`}
            >
              <svg
                viewBox={`0 0 ${waveform.W} ${waveform.H}`}
                className="block h-36 w-full overflow-visible"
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
                      className="font-mono text-[11px]"
                      fill={tokens.graphColors.label}
                    >
                      {t.label}
                    </text>
                  </g>
                ))}

                {/* Single-Stream -> Multi-Stream Phase Divider */}
                {waveform.splitX !== null && (
                  <g>
                    <line
                      x1={waveform.splitX}
                      y1={waveform.padT}
                      x2={waveform.splitX}
                      y2={waveform.padT + waveform.innerH}
                      stroke={tokens.graphColors.label}
                      strokeOpacity="0.45"
                      strokeDasharray="4 4"
                    />
                    <text
                      x={waveform.padL + (waveform.splitX - waveform.padL) / 2}
                      y={waveform.H - 4}
                      textAnchor="middle"
                      className="font-mono text-[11px]"
                      fill={tokens.graphColors.label}
                    >
                      Single-Stream
                    </text>
                    <text
                      x={waveform.splitX + (waveform.W - waveform.padR - waveform.splitX) / 2}
                      y={waveform.H - 4}
                      textAnchor="middle"
                      className="font-mono text-[11px]"
                      fill={tokens.graphColors.label}
                    >
                      Multi-Stream
                    </text>
                  </g>
                )}

                {/* Empty Baseline Hint */}
                {shownDownSamples.length === 0 && shownUpSamples.length === 0 && (
                  <text
                    x={waveform.padL + waveform.innerW / 2}
                    y={waveform.padT + waveform.innerH / 2 + 4}
                    textAnchor="middle"
                    className="text-xs"
                    fill={tokens.graphColors.label}
                  >
                    {waveform.innerW < 340 ? 'Plots here during a test' : 'Real-time Mbps curve will plot here during the speed test'}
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

                {/* Default X-Axis Captions when not phased */}
                {waveform.splitX === null && (
                  <>
                    <text
                      x={waveform.padL}
                      y={waveform.H - 4}
                      className="font-mono text-[11px]"
                      fill={tokens.graphColors.label}
                    >
                      0s
                    </text>
                    <text
                      x={waveform.W - waveform.padR}
                      y={waveform.H - 4}
                      textAnchor="end"
                      className="font-mono text-[11px]"
                      fill={tokens.graphColors.label}
                    >
                      Steady-state window (Mbps)
                    </text>
                  </>
                )}
              </svg>
            </div>
          </div>
        </section>

        {/* Right Column: Visual Route, Connection Details & Real-World Capability Readiness (4 cols) */}
        {!isFocusMode && (
        <aside className="lg:col-span-4 flex flex-col gap-5">
          {/* Connection & Server Context */}
          <div className={`rounded-xl border p-5 ${tokens.surface}`}>
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Connection &amp; Test Server</h3>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                {shownMeta?.provider || 'Cloudflare Edge'}
              </span>
            </div>

            {/* Minimalist Visual Route Strip */}
            <div
              className={`mt-3.5 flex items-center justify-between gap-2 rounded-lg border px-3 py-2.5 ${tokens.surfaceSubtle}`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-sky-500/15 text-sky-500">
                  <Monitor className="h-3.5 w-3.5" />
                </span>
                <div className="min-w-0">
                  <div className="text-xs font-semibold truncate">This PC</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    {inspectedRecord?.localLinkLabel || localLinkLabel}
                  </div>
                </div>
              </div>

              <div className="flex-1 flex flex-col items-center px-1.5 min-w-[54px]">
                <span className="font-mono text-[11px] font-medium text-sky-600 dark:text-sky-400 tabular-nums whitespace-nowrap">
                  {shownPing !== null ? `${shownPing.toFixed(0)} ms` : '— ms'}
                </span>
                <div className="mt-1 w-full border-t border-dashed border-sky-500/50" />
              </div>

              <div className="flex items-center gap-2 min-w-0 text-right">
                <div className="min-w-0">
                  <div className="text-xs font-semibold truncate">
                    {shownMeta?.serverColo ? formatColoName(shownMeta.serverColo).split(' (')[0] : 'Nearest Edge'}
                  </div>
                  <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    {shownMeta?.serverColo ? `${shownMeta.serverColo} PoP` : 'Auto'}
                  </div>
                </div>
                <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-violet-500/15 text-violet-500">
                  <Globe className="h-3.5 w-3.5" />
                </span>
              </div>
            </div>

            <p className="mt-2 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
              The time in ms is a round trip: how long a small request takes to reach the test server and come
              back. Lower is better.
            </p>

            <dl className={`mt-2 divide-y text-xs ${tokens.divider}`}>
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
                  Test Server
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
                  One Connection vs. Many
                </dt>
                <dd className="font-mono font-medium text-right tabular-nums">
                  {singleDownEfficiency !== null && dockedSingle && shownDownload
                    ? `${singleDownEfficiency}% (${dockedSingle.downloadMbps.toFixed(0)} / ${shownDownload.toFixed(0)})`
                    : '—'}
                </dd>
              </div>

              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="flex items-center gap-2 text-slate-500 dark:text-slate-400">
                  {localLinkLabel.startsWith('Wi-Fi') ? (
                    <Wifi className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <Cable className="h-3.5 w-3.5 shrink-0" />
                  )}
                  This PC Connects By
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
                      : inspectedRecord
                        ? 'Not saved with this test'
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
                Measured readiness
              </span>
            </div>

            <div className="mt-4 space-y-4">
              {/* 4K Streaming */}
              <div>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="inline-flex items-center gap-2 font-medium shrink-0">
                    <Film className="h-3.5 w-3.5 text-sky-500" />
                    4K HDR Streaming
                  </span>
                  <span className="text-slate-600 dark:text-slate-300 text-right truncate">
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
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="inline-flex items-center gap-2 font-medium shrink-0">
                    <Gamepad2 className="h-3.5 w-3.5 text-emerald-500" />
                    Online &amp; Cloud Gaming
                  </span>
                  <span className="text-slate-600 dark:text-slate-300 text-right truncate">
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
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="inline-flex items-center gap-2 font-medium shrink-0">
                    <Video className="h-3.5 w-3.5 text-violet-500" />
                    HD Video Conferencing
                  </span>
                  <span className="text-slate-600 dark:text-slate-300 text-right truncate">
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
              <div className={`mt-2 flex items-center justify-between gap-2 border-t pt-3.5 text-xs ${tokens.border}`}>
                <span className="inline-flex items-center gap-2 font-medium text-slate-600 dark:text-slate-300">
                  <HardDriveDownload className="h-3.5 w-3.5 text-slate-400" />
                  10 GB Transfer
                </span>
                <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200 text-right">
                  {readiness.singleDown10Gb
                    ? `${readiness.singleDown10Gb} single · ${readiness.down10Gb} max`
                    : `${readiness.down10Gb} down · ${readiness.up10Gb} up`}
                </span>
              </div>
            </div>
          </div>
        </aside>
        )}
      </div>

      {/* 4-Column Structured Telemetry Strip + Persistent Run History */}
      {!isFocusMode && (
      <>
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
            {dockedSingle && singleDownEfficiency !== null
              ? `Single-stream: ${dockedSingle.downloadMbps.toFixed(1)} Mbps (${singleDownEfficiency}% of max)`
              : shownDownload !== null
                ? `${(shownDownload / 8).toFixed(1)} MB/s sustained`
                : `1 stream → ${isWindowsDesktop ? '8' : '6'} parallel streams`}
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
            {dockedSingle && singleUpEfficiency !== null
              ? `Single-stream: ${dockedSingle.uploadMbps.toFixed(1)} Mbps (${singleUpEfficiency}% of max)`
              : shownUpload !== null
                ? `${(shownUpload / 8).toFixed(1)} MB/s sustained`
                : `1 stream → ${isWindowsDesktop ? '6' : '4'} parallel streams`}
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
              Click Start Test above to benchmark Single-Stream, Multi-Stream, Ping, Jitter, and Loaded Latency over time.
            </p>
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
                        title={`${formatRunDate(run.timestamp)} · ${
                          run.mode === 'combined'
                            ? 'Full (Single + Multi)'
                            : run.mode === 'single'
                              ? 'Single-Stream'
                              : 'Multi-Stream'
                        } · Down ${run.downloadMbps} Mbps · Up ${run.uploadMbps} Mbps · Ping ${run.pingMs} ms`}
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
                          {run.mode === 'combined' ? 'Full' : run.mode === 'single' ? 'Single' : 'Multi'}
                        </td>
                        <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {run.localLinkLabel || 'Local Network'}
                        </td>
                        <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {formatColoName(run.meta.serverColo)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-semibold text-sky-600 dark:text-sky-400 tabular-nums whitespace-nowrap">
                          {run.downloadMbps.toFixed(1)} Mbps
                          {run.singleStream && (
                            <span className="ml-1.5 text-[10px] font-normal text-slate-400">
                              ({run.singleStream.downloadMbps.toFixed(0)} 1×)
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-semibold text-violet-600 dark:text-violet-400 tabular-nums whitespace-nowrap">
                          {run.uploadMbps.toFixed(1)} Mbps
                          {run.singleStream && (
                            <span className="ml-1.5 text-[10px] font-normal text-slate-400">
                              ({run.singleStream.uploadMbps.toFixed(0)} 1×)
                            </span>
                          )}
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
      </>
      )}
    </div>
  );
};
