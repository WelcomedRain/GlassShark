import { useSyncExternalStore } from 'react';

export type SpeedUnit = 'bytes' | 'bits';

const SPEED_UNIT_STORAGE_KEY = 'glassshark_speed_unit_v1';
const speedUnitListeners = new Set<() => void>();

function readInitialSpeedUnit(): SpeedUnit {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(SPEED_UNIT_STORAGE_KEY) : null;
    if (raw === 'bits' || raw === 'bytes') return raw;
  } catch {
    // ignore storage access errors
  }
  return 'bytes';
}

let currentSpeedUnit: SpeedUnit = readInitialSpeedUnit();

export function getSpeedUnit(): SpeedUnit {
  return currentSpeedUnit;
}

export function setSpeedUnit(unit: SpeedUnit): void {
  if (unit !== 'bytes' && unit !== 'bits') return;
  if (currentSpeedUnit === unit) return;
  currentSpeedUnit = unit;
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(SPEED_UNIT_STORAGE_KEY, unit);
    }
  } catch {
    // ignore storage access errors
  }
  speedUnitListeners.forEach((cb) => cb());
}

function subscribeSpeedUnit(listener: () => void): () => void {
  speedUnitListeners.add(listener);
  return () => {
    speedUnitListeners.delete(listener);
  };
}

export function useSpeedUnit(): [SpeedUnit, (unit: SpeedUnit) => void] {
  const unit = useSyncExternalStore(subscribeSpeedUnit, getSpeedUnit, getSpeedUnit);
  return [unit, setSpeedUnit];
}

export function formatSpeed(bytesPerSec: number, unitOverride?: SpeedUnit): string {
  const unit = unitOverride ?? currentSpeedUnit;
  if (unit === 'bits') {
    if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 bps';
    const units = ['bps', 'Kbps', 'Mbps', 'Gbps'];
    let value = bytesPerSec * 8;
    let idx = 0;
    while (value >= 1000 && idx < units.length - 1) {
      value /= 1000;
      idx++;
    }
    const decimals = idx === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
    return `${value.toFixed(decimals)} ${units[idx]}`;
  }

  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 B/s';
  const units = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
  let value = bytesPerSec;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  const decimals = idx === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[idx]}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  const decimals = idx === 0 ? 0 : value >= 100 ? 1 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[idx]}`;
}

export function formatTime(ts: number, includeSeconds = true): string {
  const d = new Date(ts);
  return d.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: includeSeconds ? '2-digit' : undefined,
    hour12: false,
  });
}

export function formatRelativeTime(ts: number, now = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((now - ts) / 1000));
  if (diffSec < 5) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

export function downloadCsv(filename: string, headers: string[], rows: (string | number)[][]): void {
  const escapeCell = (cell: string | number): string => {
    const str = String(cell);
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const csvContent = [
    headers.map(escapeCell).join(','),
    ...rows.map((row) => row.map(escapeCell).join(',')),
  ].join('\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
