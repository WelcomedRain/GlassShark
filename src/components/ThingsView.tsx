import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Edit3,
  HardDrive,
  Laptop,
  Monitor,
  Radar,
  Router,
  ShieldBan,
  ShieldCheck,
  Smartphone,
  Wifi,
} from 'lucide-react';
import { NetworkDevice } from '../types/network';
import { formatRelativeTime } from '../utils/format';

interface ThingsViewProps {
  devices: NetworkDevice[];
  isScanning: boolean;
  onScanNetwork: () => void;
  onToggleTrust: (deviceId: string) => void;
  onToggleBlock: (deviceId: string) => void;
  onRenameDevice: (deviceId: string, name: string) => void;
}

export const ThingsView: React.FC<ThingsViewProps> = ({
  devices,
  isScanning,
  onScanNetwork,
  onToggleTrust,
  onToggleBlock,
  onRenameDevice,
}) => {
  const [filter, setFilter] = useState<'all' | 'trusted' | 'untrusted'>('all');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');

  const filtered = useMemo(() => {
    return devices.filter((d) => {
      if (filter === 'trusted' && !d.trusted) return false;
      if (filter === 'untrusted' && d.trusted) return false;
      return true;
    });
  }, [devices, filter]);

  const untrustedCount = devices.filter((d) => !d.trusted).length;

  const renderDeviceIcon = (type: NetworkDevice['type']) => {
    const cls = 'h-4 w-4 text-slate-500 dark:text-slate-400';
    switch (type) {
      case 'Router':
        return <Router className={cls} />;
      case 'Workstation':
        return <Monitor className={cls} />;
      case 'Laptop':
        return <Laptop className={cls} />;
      case 'Phone':
        return <Smartphone className={cls} />;
      case 'NAS':
        return <HardDrive className={cls} />;
      default:
        return <Wifi className={cls} />;
    }
  };

  const startEdit = (dev: NetworkDevice) => {
    setEditingId(dev.id);
    setDraftName(dev.name);
  };

  const commitEdit = (devId: string) => {
    onRenameDevice(devId, draftName);
    setEditingId(null);
  };

  return (
    <div className="space-y-6">
      {/* Subnet Header Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 border-b border-slate-200 pb-5 dark:border-slate-800">
        <div>
          <div className="text-xs text-slate-500 dark:text-slate-400">Monitored Subnet</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums dark:text-slate-100">
            192.168.1.0/24
          </div>
          <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Gateway 192.168.1.1 · ARP Neighbor Table
          </div>
        </div>

        <div>
          <div className="text-xs text-slate-500 dark:text-slate-400">Discovered Devices</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums dark:text-slate-100">
            {devices.length}
          </div>
          <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            {devices.filter((d) => d.online).length} online ·{' '}
            {devices.filter((d) => d.blocked).length} isolated
          </div>
        </div>

        <div>
          <div className="text-xs text-slate-500 dark:text-slate-400">Unrecognized Devices</div>
          <div
            className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${
              untrustedCount > 0
                ? 'text-amber-600 dark:text-amber-400'
                : 'text-emerald-600 dark:text-emerald-400'
            }`}
          >
            {untrustedCount}
          </div>
          <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            {untrustedCount > 0 ? 'Review untrusted MAC addresses' : 'All LAN hosts verified'}
          </div>
        </div>
      </div>

      {/* LAN Devices Table */}
      <section className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <div className="inline-flex items-center rounded-md bg-slate-100 p-0.5 dark:bg-slate-900">
            {(
              [
                { id: 'all', label: 'All Devices' },
                { id: 'trusted', label: 'Trusted' },
                { id: 'untrusted', label: 'Unrecognized' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`rounded px-3 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                  filter === tab.id
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onScanNetwork}
            disabled={isScanning}
            className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white whitespace-nowrap transition-colors hover:bg-slate-800 disabled:opacity-60 dark:bg-sky-600 dark:hover:bg-sky-500"
          >
            <Radar className={`h-3.5 w-3.5 ${isScanning ? 'animate-spin' : ''}`} />
            {isScanning ? 'Scanning Subnet...' : 'Scan Network'}
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <th className="py-2.5 pl-4 pr-3 font-medium">Device &amp; Vendor</th>
                <th className="px-3 py-2.5 font-medium">IP Address</th>
                <th className="px-3 py-2.5 font-medium">MAC Address</th>
                <th className="px-3 py-2.5 font-medium">Trust State</th>
                <th className="px-3 py-2.5 font-medium text-right">RTT</th>
                <th className="py-2.5 pl-3 pr-4 font-medium text-right">Controls</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80 dark:divide-slate-800/80">
              {filtered.map((dev) => (
                <tr
                  key={dev.id}
                  className={`transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/40 ${
                    !dev.trusted && !dev.blocked ? 'bg-amber-50/40 dark:bg-amber-950/15' : ''
                  }`}
                >
                  <td className="py-3 pl-4 pr-3">
                    <div className="flex items-start gap-2.5">
                      <div className="mt-0.5 shrink-0">{renderDeviceIcon(dev.type)}</div>
                      <div className="min-w-0">
                        {editingId === dev.id ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={draftName}
                              onChange={(e) => setDraftName(e.target.value)}
                              onKeyDown={(e) => e.key === 'Enter' && commitEdit(dev.id)}
                              className="w-44 rounded border border-sky-500 bg-white px-2 py-0.5 text-xs text-slate-900 focus:outline-none dark:bg-slate-900 dark:text-slate-100"
                              autoFocus
                            />
                            <button
                              type="button"
                              onClick={() => commitEdit(dev.id)}
                              className="rounded p-1 text-emerald-600 hover:bg-emerald-500/10"
                              aria-label="Save device name"
                            >
                              <Check className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5">
                            <span className="font-medium text-slate-900 dark:text-slate-100">
                              {dev.name}
                            </span>
                            <button
                              type="button"
                              onClick={() => startEdit(dev)}
                              className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                              title="Rename device"
                              aria-label={`Rename ${dev.name}`}
                            >
                              <Edit3 className="h-3 w-3" />
                            </button>
                          </div>
                        )}
                        <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                          {dev.vendor} · {dev.type} · Seen {formatRelativeTime(dev.lastSeen)}
                        </div>
                      </div>
                    </div>
                  </td>

                  <td className="px-3 py-3 font-mono tabular-nums text-slate-800 dark:text-slate-200 whitespace-nowrap">
                    {dev.ip}
                  </td>
                  <td className="px-3 py-3 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    {dev.mac}
                  </td>
                  <td className="px-3 py-3 whitespace-nowrap">
                    {dev.blocked ? (
                      <span className="inline-flex items-center gap-1 font-medium text-red-600 dark:text-red-400">
                        <ShieldBan className="h-3.5 w-3.5" />
                        Isolated
                      </span>
                    ) : dev.trusted ? (
                      <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                        <ShieldCheck className="h-3.5 w-3.5" />
                        Trusted
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        Unrecognized
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                    {dev.latencyMs === 0 ? '<1 ms' : `${dev.latencyMs} ms`}
                  </td>
                  <td className="py-3 pl-3 pr-4 text-right whitespace-nowrap">
                    {dev.type === 'Workstation' ? (
                      <span className="text-[11px] text-slate-400">Local host</span>
                    ) : (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onToggleTrust(dev.id)}
                          className="rounded border border-slate-300 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                        >
                          {dev.trusted ? 'Mark Untrusted' : 'Trust Device'}
                        </button>
                        <button
                          type="button"
                          onClick={() => onToggleBlock(dev.id)}
                          className={`rounded border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                            dev.blocked
                              ? 'border-emerald-600/40 text-emerald-600 hover:bg-emerald-500/10 dark:text-emerald-400'
                              : 'border-red-500/40 text-red-600 hover:bg-red-500/10 dark:text-red-400'
                          }`}
                        >
                          {dev.blocked ? 'Unblock' : 'Isolate'}
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
