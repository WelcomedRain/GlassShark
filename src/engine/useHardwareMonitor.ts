import { useEffect, useRef, useState } from 'react';
import { NetworkApp } from '../types/network';

export interface HardwarePoint {
  timestamp: number;
  cpuPct: number;
  ramPct: number;
  /** `null` where the series is not sampled, so the chart draws nothing. */
  gpuPct: number | null;
  diskReadMBs: number | null;
  diskWriteMBs: number | null;
}

export interface ProcessResource {
  id: string;
  appId?: string;
  name: string;
  binaryName: string;
  pid: number;
  cpuPct: number;
  ramMB: number;
  diskMBs: number;
  netBps: number;
  suspicious: boolean;
}

export interface HardwareSnapshot {
  cpuPct: number;
  cpuUserPct: number;
  cpuSysPct: number;
  cpuClockGhz: number;
  cores: number[];
  ramUsedGB: number;
  ramTotalGB: number;
  gpuName: string;
  diskUsedGB: number;
  diskTotalGB: number;
  disks?: { drive: string; usedGB: number; totalGB: number }[];
  nicName: string;
  nicLinkMbps: number;
  /**
   * `null` means "Windows did not give us this", and the page omits the reading
   * rather than printing a stand-in. Every one of these used to hold a literal
   * that the Windows poll never overwrote, so each showed the same figure on
   * every machine for the life of the process: CPU 54 degC, GPU 46 degC / 34 W,
   * VRAM 3.1 GB, Cached 6.4 GB, Swap 0.4 GB, 0 drops.
   *
   * CPU temperature is absent on purpose: ACPI thermal zones read UNAVAILABLE
   * on consumer hardware, and every other source needs a kernel driver, which
   * this app will not ship.
   *
   * The GPU figures come from nvidia-smi, which arrives with the NVIDIA display
   * driver and so needs nothing installed on a machine that has an NVIDIA card.
   * `gpuSensorSource` is null on every other machine, and the page hides the
   * GPU view rather than drawing an empty chart.
   */
  ramCachedGB: number | null;
  ramSwapGB: number | null;
  gpuSensorSource: 'nvidia-smi' | null;
  gpuPct: number | null;
  gpuTempC: number | null;
  gpuPowerW: number | null;
  gpuClockMhz: number | null;
  gpuMemClockMhz: number | null;
  gpuFanPct: number | null;
  vramUsedGB: number | null;
  vramTotalGB: number | null;
  /**
   * Board and CPU sensors. Windows publishes none of these without a kernel
   * driver, so they come from LibreHardwareMonitor if the user runs it and are
   * null otherwise -- which is the ordinary case. `boardSensorSource` is the
   * flag the page reads before showing any of them; GlassShark never requires
   * a second app to be running.
   */
  boardSensorSource: 'librehardwaremonitor' | null;
  cpuTempC: number | null;
  cpuPackageW: number | null;
  gpuHotSpotTempC: number | null;
  vrmTempC: number | null;
  pchTempC: number | null;
  systemDriveTempC: number | null;
  systemDriveName: string | null;
  diskReadMBs: number | null;
  diskWriteMBs: number | null;
  packetsInPerSec: number | null;
  packetsOutPerSec: number | null;
  packetDrops: number | null;
  uptimeSeconds: number;
  history: HardwarePoint[];
  processes: ProcessResource[];
}

const IS_WINDOWS_DESKTOP =
  typeof window !== 'undefined' && Boolean(window.glasssharkDesktop?.isWindows);

/**
 * Sixty sine-wave points, for the browser preview only.
 *
 * This used to seed the desktop app too, so a Windows user's first view of the
 * Hardware page was a minute of invented history that real samples then pushed
 * out one at a time. On the desktop the chart now starts empty and fills.
 */
function buildInitialHardwareHistory(): HardwarePoint[] {
  if (IS_WINDOWS_DESKTOP) return [];
  const now = Date.now();
  const points: HardwarePoint[] = [];
  for (let i = 60; i >= 1; i--) {
    const t = (60 - i) * 0.22;
    const cpu = Math.round(24 + 12 * Math.sin(t) + 5 * Math.cos(t * 2.1));
    const ram = Number((56.4 + 1.8 * Math.sin(t * 0.4)).toFixed(1));
    const gpu = Math.round(14 + 8 * Math.cos(t * 0.7));
    const read = Number((18 + 24 * Math.abs(Math.sin(t * 1.4))).toFixed(1));
    const write = Number((9 + 14 * Math.abs(Math.cos(t * 1.1))).toFixed(1));
    points.push({
      timestamp: now - i * 1000,
      cpuPct: Math.min(98, Math.max(4, cpu)),
      ramPct: Math.min(95, Math.max(20, ram)),
      gpuPct: Math.min(98, Math.max(2, gpu)),
      diskReadMBs: read,
      diskWriteMBs: write,
    });
  }
  return points;
}

export interface MeasuredPacketCounters {
  packetsInPerSec: number;
  packetsOutPerSec: number;
  packetDrops: number;
}

export function useHardwareMonitor(
  apps: NetworkApp[],
  currentInBps: number,
  currentOutBps: number,
  isPaused: boolean,
  /**
   * Adapter packet counters measured by the network poll. Passed in rather than
   * queried again here: Get-NetAdapterStatistics costs about 470 ms and the
   * network snapshot already deltas exactly these counters every 1200 ms.
   */
  packetCounters?: MeasuredPacketCounters | null
): HardwareSnapshot {
  const tickRef = useRef(0);
  const appsRef = useRef(apps);
  const trafficRef = useRef({ inBps: currentInBps, outBps: currentOutBps });
  const packetCountersRef = useRef(packetCounters ?? null);

  useEffect(() => {
    appsRef.current = apps;
  }, [apps]);

  useEffect(() => {
    trafficRef.current = { inBps: currentInBps, outBps: currentOutBps };
  }, [currentInBps, currentOutBps]);

  useEffect(() => {
    packetCountersRef.current = packetCounters ?? null;
  }, [packetCounters]);

  const [snapshot, setSnapshot] = useState<HardwareSnapshot>(() => {
    const hist = buildInitialHardwareHistory();
    const last = hist.length > 0 ? hist[hist.length - 1] : null;

    // On the desktop every figure here is a placeholder that the first poll
    // replaces, so none of them may be a plausible-looking number: anything the
    // poll does not supply has to arrive as null and stay null.
    if (IS_WINDOWS_DESKTOP) {
      return {
        cpuPct: 0,
        cpuUserPct: 0,
        cpuSysPct: 0,
        cpuClockGhz: 0,
        cores: [],
        ramUsedGB: 0,
        ramTotalGB: 0,
        gpuName: '',
        gpuSensorSource: null,
        gpuPct: null,
        gpuTempC: null,
        gpuPowerW: null,
        gpuClockMhz: null,
        gpuMemClockMhz: null,
        gpuFanPct: null,
        vramUsedGB: null,
        vramTotalGB: null,
        boardSensorSource: null,
        cpuTempC: null,
        cpuPackageW: null,
        gpuHotSpotTempC: null,
        vrmTempC: null,
        pchTempC: null,
        systemDriveTempC: null,
        systemDriveName: null,
        ramCachedGB: null,
        ramSwapGB: null,
        diskReadMBs: null,
        diskWriteMBs: null,
        diskUsedGB: 0,
        diskTotalGB: 0,
        nicName: '',
        nicLinkMbps: 0,
        packetsInPerSec: null,
        packetsOutPerSec: null,
        packetDrops: null,
        uptimeSeconds: 0,
        history: hist,
        processes: [],
      };
    }

    return {
      cpuPct: last!.cpuPct,
      cpuUserPct: Math.round(last!.cpuPct * 0.76),
      cpuSysPct: Math.round(last!.cpuPct * 0.24),
      cpuClockGhz: 4.18,
      cores: [32, 24, 41, 18, 29, 21, 36, 15],
      ramUsedGB: 18.2,
      ramTotalGB: 32.0,
      ramCachedGB: 6.4,
      ramSwapGB: 0.4,
      gpuName: 'NVIDIA RTX 4070 Super',
      gpuSensorSource: 'nvidia-smi',
      gpuPct: last!.gpuPct,
      gpuTempC: 52,
      gpuPowerW: 68,
      gpuClockMhz: 1980,
      gpuMemClockMhz: 10501,
      gpuFanPct: 38,
      vramUsedGB: 3.1,
      vramTotalGB: 12,
      boardSensorSource: 'librehardwaremonitor',
      cpuTempC: 46,
      cpuPackageW: 62,
      gpuHotSpotTempC: 58,
      vrmTempC: 41,
      pchTempC: 55,
      systemDriveTempC: 38,
      systemDriveName: 'Samsung SSD 990 PRO 2TB',
      diskReadMBs: last!.diskReadMBs,
      diskWriteMBs: last!.diskWriteMBs,
      diskUsedGB: 642,
      diskTotalGB: 1000,
      nicName: 'Intel I226-V 2.5GbE',
      nicLinkMbps: 2500,
      packetsInPerSec: 1180,
      packetsOutPerSec: 460,
      packetDrops: 0,
      uptimeSeconds: 189_420,
      history: hist,
      processes: [],
    };
  });

  const isWindowsDesktop = IS_WINDOWS_DESKTOP;

  useEffect(() => {
    if (!isWindowsDesktop || isPaused) return;
    const desktopApi = window.glasssharkDesktop;
    if (!desktopApi) return;

    let cancelled = false;
    let busy = false;

    const pollHw = async () => {
      if (busy || cancelled) return;
      busy = true;
      try {
        const hw = await desktopApi.pollHardwareSnapshot();
        if (cancelled || !hw?.supported) return;
        const now = hw.timestamp || Date.now();
        const cpuPct = Math.min(100, Math.max(0, Math.round(hw.cpuPct || 0)));
        const ramTotalGB = Math.max(1, hw.ramTotalGB || 16);
        const ramUsedGB = Math.min(ramTotalGB, Math.max(0.5, hw.ramUsedGB || 4));
        const ramPct = Number(((ramUsedGB / ramTotalGB) * 100).toFixed(1));
        const coreCount = Math.min(16, Math.max(4, hw.cpuCores || 8));
        const { inBps, outBps } = trafficRef.current;
        const liveApps = appsRef.current;

        const appByPid = new Map<number, NetworkApp>();
        for (const a of liveApps) {
          appByPid.set(a.pid, a);
        }

        const processes: ProcessResource[] = (hw.processes || []).map((p) => {
          const matchedApp = appByPid.get(p.pid);
          return {
            id: matchedApp?.id || `win-proc-${p.pid}`,
            appId: matchedApp?.id,
            name: matchedApp?.name || p.name,
            binaryName: matchedApp?.binaryName || `${p.name}.exe`,
            pid: p.pid,
            cpuPct: p.cpuPct,
            ramMB: Math.round(p.ramMB),
            diskMBs: 0,
            netBps: matchedApp ? matchedApp.inBps + matchedApp.outBps : 0,
            suspicious: matchedApp?.riskLevel === 'suspicious',
          };
        });

        const num = (v: number | null | undefined): number | null =>
          typeof v === 'number' && Number.isFinite(v) ? v : null;

        const diskReadMBs = num(hw.diskReadMBs);
        const diskWriteMBs = num(hw.diskWriteMBs);

        // Measured by nvidia-smi, or null on a machine with no NVIDIA driver to
        // ask. It was previously null on every machine, because the Windows
        // per-engine counters cost ~4.8 s to read and nothing cheaper existed.
        const gpuPct = num(hw.gpuPct);

        setSnapshot((prev) => {
          const nextPoint: HardwarePoint = {
            timestamp: now,
            cpuPct,
            ramPct,
            gpuPct,
            diskReadMBs,
            diskWriteMBs,
          };
          return {
            ...prev,
            cpuPct,
            // Measured by the processor perf counters, not a fixed 78/22 split.
            cpuUserPct: Math.min(100, Math.max(0, Math.round(hw.cpuUserPct ?? 0))),
            cpuSysPct: Math.min(100, Math.max(0, Math.round(hw.cpuSysPct ?? 0))),
            cpuClockGhz: hw.cpuClockGhz || prev.cpuClockGhz,
            // Real per-core figures. Previously cpuPct + sin(now / 1500 + i) * 6,
            // which animated convincingly and meant nothing.
            cores:
              Array.isArray(hw.cores) && hw.cores.length > 0
                ? hw.cores.map((c) => Math.min(100, Math.max(0, Math.round(c))))
                : Array.from({ length: coreCount }, () => cpuPct),
            ramUsedGB,
            ramTotalGB,
            ramCachedGB: num(hw.ramCachedGB),
            ramSwapGB: num(hw.ramSwapGB),
            gpuName: hw.gpuName || prev.gpuName,
            gpuSensorSource: hw.gpuSensorSource ?? null,
            gpuPct,
            gpuTempC: num(hw.gpuTempC),
            gpuPowerW: num(hw.gpuPowerW),
            gpuClockMhz: num(hw.gpuClockMhz),
            gpuMemClockMhz: num(hw.gpuMemClockMhz),
            gpuFanPct: num(hw.gpuFanPct),
            vramUsedGB: num(hw.vramUsedGB),
            vramTotalGB: num(hw.vramTotalGB),
            boardSensorSource: hw.boardSensorSource ?? null,
            cpuTempC: num(hw.cpuTempC),
            cpuPackageW: num(hw.cpuPackageW),
            gpuHotSpotTempC: num(hw.gpuHotSpotTempC),
            vrmTempC: num(hw.vrmTempC),
            pchTempC: num(hw.pchTempC),
            systemDriveTempC: num(hw.systemDriveTempC),
            systemDriveName: hw.systemDriveName ?? null,
            diskReadMBs,
            diskWriteMBs,
            diskUsedGB: hw.diskUsedGB || prev.diskUsedGB,
            diskTotalGB: hw.diskTotalGB || prev.diskTotalGB,
            disks: Array.isArray(hw.disks) && hw.disks.length > 0 ? hw.disks : prev.disks,
            nicName: hw.nicName || prev.nicName,
            nicLinkMbps: hw.nicLinkMbps || prev.nicLinkMbps,
            // Measured adapter counters, carried in from the network poll.
            packetsInPerSec: packetCountersRef.current?.packetsInPerSec ?? null,
            packetsOutPerSec: packetCountersRef.current?.packetsOutPerSec ?? null,
            packetDrops: packetCountersRef.current?.packetDrops ?? null,
            uptimeSeconds: hw.uptimeSeconds || prev.uptimeSeconds,
            history: [...prev.history, nextPoint].slice(-60),
            processes,
          };
        });

        // Hand the same sample to the recorder, which averages it into
        // 10-second and 60-second slots. This is the only place the machine's
        // vital signs are kept beyond the sixty points the page draws, and it
        // rides on the poll that was happening anyway rather than adding one.
        //
        // Deliberately not awaited: a slow or failed write must never hold up
        // or break the live view, and a dropped sample is a 10-second gap in a
        // week of history.
        const traffic = trafficRef.current;
        // Guarded rather than optional-chained: if an older preload has no
        // recorder, calling through would throw on every single poll.
        void desktopApi.recordVitals?.({
            cpuPct,
            cpuUserPct: num(hw.cpuUserPct),
            cpuKernelPct: num(hw.cpuSysPct),
            cpuClockGHz: num(hw.cpuClockGhz),
            cpuTempC: num(hw.cpuTempC),
            ramUsedGB,
            ramTotalGB,
            ramCachedGB: num(hw.ramCachedGB),
            swapUsedGB: num(hw.ramSwapGB),
            diskReadMBs,
            diskWriteMBs,
            // Declared in the schema but not collected yet, so they record as
            // absent. Naming them now means switching the collection on later
            // does not change the file layout and wipe the history.
            diskBusyPct: null,
            diskQueue: null,
            gpuPct,
            gpuTempC: num(hw.gpuTempC),
            vramUsedGB: num(hw.vramUsedGB),
            gpuPowerW: num(hw.gpuPowerW),
            netInMbps: traffic ? (traffic.inBps * 8) / 1e6 : null,
            netOutMbps: traffic ? (traffic.outBps * 8) / 1e6 : null,
          })?.catch(() => {
            /* recording is best-effort; the live view does not depend on it */
          });
      } catch {
        // Ignore transient CIM query timeouts
      } finally {
        busy = false;
      }
    };

    pollHw();
    const timer = window.setInterval(pollHw, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isWindowsDesktop, isPaused]);

  useEffect(() => {
    if (isWindowsDesktop || isPaused) return;

    const timer = window.setInterval(() => {
      tickRef.current += 1;
      const t = tickRef.current;
      const now = Date.now();
      const liveApps = appsRef.current;
      const { inBps, outBps } = trafficRef.current;

      // Suspicious running processes inflate CPU slightly for realistic correlation
      const activeThreats = liveApps.filter(
        (a) => a.riskLevel === 'suspicious' && a.firewallState === 'allowed'
      );
      const minerLoad = activeThreats.some((a) => a.name.toLowerCase().includes('crypto'))
        ? 38
        : activeThreats.length * 6;

      const baseCpu = 22 + 10 * Math.sin(t * 0.28) + (Math.random() - 0.5) * 8 + minerLoad;
      const cpuPct = Math.min(99, Math.max(5, Math.round(baseCpu)));
      const cpuSysPct = Math.max(2, Math.round(cpuPct * (0.21 + Math.random() * 0.08)));
      const cpuUserPct = Math.max(1, cpuPct - cpuSysPct);

      const cores = Array.from({ length: 8 }, (_, idx) => {
        const wave = cpuPct + Math.sin(t * 0.4 + idx * 1.1) * 14 + (Math.random() - 0.5) * 10;
        return Math.min(100, Math.max(3, Math.round(wave)));
      });

      const ramTotalGB = 32.0;
      const ramUsedGB = Number(
        Math.min(
          30.5,
          Math.max(12.4, 18.1 + Math.sin(t * 0.08) * 0.9 + activeThreats.length * 0.45 + (Math.random() - 0.5) * 0.15)
        ).toFixed(1)
      );
      const ramPct = Number(((ramUsedGB / ramTotalGB) * 100).toFixed(1));

      const gpuPct = Math.min(
        98,
        Math.max(4, Math.round(14 + 7 * Math.cos(t * 0.2) + (Math.random() - 0.5) * 6 + (minerLoad > 20 ? 22 : 0)))
      );

      const diskReadMBs = Number(
        Math.max(0.4, 14 + 18 * Math.abs(Math.sin(t * 0.35)) + Math.random() * 12).toFixed(1)
      );
      const diskWriteMBs = Number(
        Math.max(0.2, 6 + 11 * Math.abs(Math.cos(t * 0.3)) + Math.random() * 8).toFixed(1)
      );

      // Build process resource rows correlated with live networked apps + local OS processes
      const processRows: ProcessResource[] = [
        ...liveApps.map((app, idx) => {
          const isRunning = app.firewallState !== 'blocked';
          const isMiner = app.name.toLowerCase().includes('crypto') && isRunning;
          const baseAppCpu =
            app.category === 'Browser'
              ? 8.4
              : app.category === 'Development'
                ? 5.6
                : app.category === 'Communication'
                  ? 4.1
                  : app.riskLevel === 'suspicious' && isRunning
                    ? isMiner
                      ? 34.5
                      : 5.8
                    : 1.2;
          const appCpu = Number(
            Math.max(0.1, baseAppCpu + Math.sin(t * 0.3 + idx) * 1.4 + Math.random() * 0.8).toFixed(1)
          );
          const baseRam =
            app.category === 'Browser'
              ? 3420
              : app.name.includes('Docker')
                ? 2840
                : app.name.includes('Visual Studio')
                  ? 1680
                  : app.name.includes('Zoom')
                    ? 740
                    : app.name.includes('Slack')
                      ? 690
                      : app.name.includes('Spotify')
                        ? 410
                        : 180;
          const appRam = Math.round(baseRam + Math.sin(t * 0.12 + idx) * 28);
          const appDisk = Number(
            Math.max(0, (app.category === 'Development' || app.category === 'Cloud Sync' ? 4.2 : 0.7) * Math.random() * 2.5).toFixed(1)
          );
          return {
            id: app.id,
            appId: app.id,
            name: app.name,
            binaryName: app.binaryName,
            pid: app.pid,
            cpuPct: appCpu,
            ramMB: appRam,
            diskMBs: appDisk,
            netBps: app.inBps + app.outBps,
            suspicious: app.riskLevel === 'suspicious',
          };
        }),
        {
          id: 'sys-kernel',
          name: 'System & NT Kernel',
          binaryName: 'ntoskrnl.exe',
          pid: 4,
          cpuPct: Number((2.2 + Math.random() * 1.3).toFixed(1)),
          ramMB: 912,
          diskMBs: Number((3.1 + Math.random() * 4.5).toFixed(1)),
          netBps: 0,
          suspicious: false,
        },
        {
          id: 'sys-dwm',
          name: 'Desktop Window Manager',
          binaryName: 'dwm.exe',
          pid: 1184,
          cpuPct: Number((1.9 + Math.random() * 1.1).toFixed(1)),
          ramMB: 648,
          diskMBs: 0.1,
          netBps: 0,
          suspicious: false,
        },
      ];

      setSnapshot((prev) => {
        const nextPoint: HardwarePoint = {
          timestamp: now,
          cpuPct,
          ramPct,
          gpuPct,
          diskReadMBs,
          diskWriteMBs,
        };
        const nextHistory = [...prev.history, nextPoint].slice(-60);
        return {
          ...prev,
          cpuPct,
          cpuUserPct,
          cpuSysPct,
          cpuClockGhz: Number((3.65 + (cpuPct / 100) * 1.45).toFixed(2)),
          cores,
          ramUsedGB,
          ramCachedGB: Number((6.2 + Math.cos(t * 0.05) * 0.3).toFixed(1)),
          gpuPct,
          // Tracked off utilization so the preview reads as one coherent card.
          // The memory clock is left alone on purpose: a real card pins it to a
          // P-state, so a constant is the accurate shape.
          gpuTempC: Math.round(44 + (gpuPct / 100) * 26),
          gpuPowerW: Math.round(38 + (gpuPct / 100) * 180),
          gpuClockMhz: Math.round(1200 + (gpuPct / 100) * 1500),
          gpuFanPct: Math.round(30 + (gpuPct / 100) * 45),
          // Board sensors track their loads for the same reason.
          cpuTempC: Math.round(38 + (cpuPct / 100) * 34),
          cpuPackageW: Math.round(22 + (cpuPct / 100) * 130),
          gpuHotSpotTempC: Math.round(52 + (gpuPct / 100) * 28),
          vrmTempC: Math.round(36 + (cpuPct / 100) * 18),
          vramUsedGB: Number((3.0 + (gpuPct / 100) * 1.6).toFixed(1)),
          diskReadMBs,
          diskWriteMBs,
          packetsInPerSec: Math.round(inBps / 920),
          packetsOutPerSec: Math.round(outBps / 780),
          packetDrops:
            (prev.packetDrops ?? 0) +
            (Math.random() < 0.04 && activeThreats.length > 0 ? 1 : 0),
          uptimeSeconds: prev.uptimeSeconds + 1,
          history: nextHistory,
          processes: processRows,
        };
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [isWindowsDesktop, isPaused]);

  return snapshot;
}
