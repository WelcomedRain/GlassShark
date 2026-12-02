import { useEffect, useRef, useState } from 'react';
import { NetworkApp } from '../types/network';

export interface HardwarePoint {
  timestamp: number;
  cpuPct: number;
  ramPct: number;
  gpuPct: number;
  diskReadMBs: number;
  diskWriteMBs: number;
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
  cpuTempC: number;
  cores: number[];
  ramUsedGB: number;
  ramTotalGB: number;
  ramCachedGB: number;
  ramSwapGB: number;
  gpuName: string;
  gpuPct: number;
  vramUsedGB: number;
  vramTotalGB: number;
  gpuTempC: number;
  gpuPowerW: number;
  diskReadMBs: number;
  diskWriteMBs: number;
  diskUsedGB: number;
  diskTotalGB: number;
  disks?: { drive: string; usedGB: number; totalGB: number }[];
  diskActivePct: number;
  nicName: string;
  nicLinkMbps: number;
  packetsInPerSec: number;
  packetsOutPerSec: number;
  packetDrops: number;
  uptimeSeconds: number;
  history: HardwarePoint[];
  processes: ProcessResource[];
}

function buildInitialHardwareHistory(): HardwarePoint[] {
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

export function useHardwareMonitor(
  apps: NetworkApp[],
  currentInBps: number,
  currentOutBps: number,
  isPaused: boolean
): HardwareSnapshot {
  const tickRef = useRef(0);
  const appsRef = useRef(apps);
  const trafficRef = useRef({ inBps: currentInBps, outBps: currentOutBps });

  useEffect(() => {
    appsRef.current = apps;
  }, [apps]);

  useEffect(() => {
    trafficRef.current = { inBps: currentInBps, outBps: currentOutBps };
  }, [currentInBps, currentOutBps]);

  const [snapshot, setSnapshot] = useState<HardwareSnapshot>(() => {
    const hist = buildInitialHardwareHistory();
    const last = hist[hist.length - 1];
    return {
      cpuPct: last.cpuPct,
      cpuUserPct: Math.round(last.cpuPct * 0.76),
      cpuSysPct: Math.round(last.cpuPct * 0.24),
      cpuClockGhz: 4.18,
      cpuTempC: 54,
      cores: [32, 24, 41, 18, 29, 21, 36, 15],
      ramUsedGB: 18.2,
      ramTotalGB: 32.0,
      ramCachedGB: 6.4,
      ramSwapGB: 0.4,
      gpuName: 'NVIDIA RTX 4070 Super',
      gpuPct: last.gpuPct,
      vramUsedGB: 3.1,
      vramTotalGB: 12.0,
      gpuTempC: 46,
      gpuPowerW: 34,
      diskReadMBs: last.diskReadMBs,
      diskWriteMBs: last.diskWriteMBs,
      diskUsedGB: 642,
      diskTotalGB: 1000,
      diskActivePct: 12,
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

  const isWindowsDesktop =
    typeof window !== 'undefined' && Boolean(window.glasssharkDesktop?.isWindows);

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

        setSnapshot((prev) => {
          const nextPoint: HardwarePoint = {
            timestamp: now,
            cpuPct,
            ramPct,
            gpuPct: prev.gpuPct,
            diskReadMBs: 0,
            diskWriteMBs: 0,
          };
          return {
            ...prev,
            cpuPct,
            cpuUserPct: Math.round(cpuPct * 0.78),
            cpuSysPct: Math.max(0, cpuPct - Math.round(cpuPct * 0.78)),
            cpuClockGhz: hw.cpuClockGhz || prev.cpuClockGhz,
            cores: Array.from({ length: coreCount }, (_, i) =>
              Math.min(100, Math.max(1, Math.round(cpuPct + Math.sin(now / 1500 + i) * 6)))
            ),
            ramUsedGB,
            ramTotalGB,
            gpuName: hw.gpuName || prev.gpuName,
            vramTotalGB: hw.vramTotalGB || prev.vramTotalGB,
            diskUsedGB: hw.diskUsedGB || prev.diskUsedGB,
            diskTotalGB: hw.diskTotalGB || prev.diskTotalGB,
            disks: Array.isArray(hw.disks) && hw.disks.length > 0 ? hw.disks : prev.disks,
            nicName: hw.nicName || prev.nicName,
            nicLinkMbps: hw.nicLinkMbps || prev.nicLinkMbps,
            packetsInPerSec: Math.round(inBps / 920),
            packetsOutPerSec: Math.round(outBps / 780),
            uptimeSeconds: hw.uptimeSeconds || prev.uptimeSeconds,
            history: [...prev.history, nextPoint].slice(-60),
            processes,
          };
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
          cpuTempC: Math.round(44 + cpuPct * 0.34),
          cores,
          ramUsedGB,
          ramCachedGB: Number((6.2 + Math.cos(t * 0.05) * 0.3).toFixed(1)),
          gpuPct,
          vramUsedGB: Number((3.0 + (gpuPct / 100) * 1.6).toFixed(1)),
          gpuTempC: Math.round(41 + gpuPct * 0.28),
          gpuPowerW: Math.round(24 + gpuPct * 1.35),
          diskReadMBs,
          diskWriteMBs,
          diskActivePct: Math.min(100, Math.round((diskReadMBs + diskWriteMBs) * 0.45)),
          packetsInPerSec: Math.round(inBps / 920),
          packetsOutPerSec: Math.round(outBps / 780),
          packetDrops: prev.packetDrops + (Math.random() < 0.04 && activeThreats.length > 0 ? 1 : 0),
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
