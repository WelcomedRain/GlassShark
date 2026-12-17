/**
 * Which apps the stacked ribbon draws, in which slot, in which colour.
 *
 * Extracted from TrafficGraphCanvas so it can be tested directly. The bug this
 * replaces was not visible in a running preview unless the ranking happened to
 * move while you watched, which made it untestable in place.
 *
 * The old behaviour: pick the top five apps by instantaneous rate, then assign
 * `palette[rank]`. Colour was bound to rank, so an app falling from 1st to 3rd
 * changed colour and the app that replaced it inherited the old one -- the
 * painted history was relabelled every time the ranking moved. Selecting by
 * instantaneous rate also dropped an app that had dominated earlier in the
 * window the moment it went quiet, erasing its history from the chart.
 */

/** Only the fields the ribbon needs, so NetworkApp structurally satisfies it. */
export interface RibbonApp {
  id: string;
  name: string;
  firewallState: string;
  riskLevel?: string;
  inBps: number;
  outBps: number;
}

export interface RibbonSeries {
  id: string;
  name: string;
  color: string;
}

export const RIBBON_SUSPICIOUS_COLOR = '#EF4444';
export const RIBBON_MAX_SERIES = 5;

/**
 * `slots` and `colors` are carried across calls (they live in refs in the
 * component) and are mutated in place. Every mutation is idempotent, so
 * StrictMode's double render cannot duplicate a slot or burn a second colour.
 *
 * @param apps          current snapshot
 * @param windowAppBytes cumulative bytes per app over the visible window
 * @param palette       theme colours
 * @param slots         stacking order, oldest member first; mutated
 * @param colors        app id -> colour; mutated
 */
export function resolveRibbonSeries(
  apps: RibbonApp[],
  windowAppBytes: Map<string, number>,
  palette: string[],
  slots: string[],
  colors: Map<string, string>,
  maxSeries: number = RIBBON_MAX_SERIES
): RibbonSeries[] {
  const eligible = apps.filter((a) => a.firewallState === 'allowed');
  const byId = new Map(eligible.map((a) => [a.id, a]));

  // Chosen by cumulative bytes over the window. Instantaneous rate only breaks
  // ties, so a brief spike cannot evict an app that carried the window.
  const chosen = eligible
    .map((a) => ({
      id: a.id,
      bytes: windowAppBytes.get(a.id) ?? 0,
      bps: a.inBps + a.outBps,
    }))
    .filter((x) => x.bytes > 0 || x.bps > 0)
    .sort((x, y) => y.bytes - x.bytes || y.bps - x.bps || (x.id < y.id ? -1 : 1))
    .slice(0, maxSeries)
    .map((x) => x.id);
  const chosenSet = new Set(chosen);

  // Hold existing slots; newcomers append rather than displacing anyone.
  for (let i = slots.length - 1; i >= 0; i--) {
    if (!chosenSet.has(slots[i])) slots.splice(i, 1);
  }
  for (const id of chosen) {
    if (!slots.includes(id)) slots.push(id);
  }

  // Release colours of departed apps, so a long session cannot exhaust the
  // palette and hand two visible apps the same colour.
  for (const id of Array.from(colors.keys())) {
    if (!chosenSet.has(id)) colors.delete(id);
  }
  const used = new Set(colors.values());
  for (const id of slots) {
    if (colors.has(id)) continue;
    const free = palette.find((c) => !used.has(c)) ?? palette[slots.indexOf(id) % palette.length];
    colors.set(id, free);
    used.add(free);
  }

  return slots.map((id) => {
    const app = byId.get(id);
    return {
      id,
      name: app?.name ?? id,
      color:
        app?.riskLevel === 'suspicious' ? RIBBON_SUSPICIOUS_COLOR : colors.get(id) ?? palette[0],
    };
  });
}

/**
 * Cumulative bytes per app across the visible window.
 *
 * perAppIn/perAppOut hold rates, and history has three resolution tiers
 * (1s / 10s / 2m buckets), so every sample is weighted by its own interval
 * rather than counted equally.
 */
export function accumulateWindowBytes(
  history: { timestamp: number; perAppIn: Record<string, number>; perAppOut: Record<string, number> }[],
  spanMs: number,
  channel: 'all' | 'inbound' | 'outbound'
): Map<string, number> {
  const totals = new Map<string, number>();
  if (history.length === 0) return totals;
  const cutoffTs = history[history.length - 1].timestamp - spanMs;
  let prevTs = 0;
  for (const p of history) {
    if (p.timestamp < cutoffTs) {
      prevTs = p.timestamp;
      continue;
    }
    const dtSec = prevTs > 0 ? Math.min(300, (p.timestamp - prevTs) / 1000) : 1;
    prevTs = p.timestamp;
    const ids = new Set([...Object.keys(p.perAppIn), ...Object.keys(p.perAppOut)]);
    for (const id of ids) {
      const inBps = p.perAppIn[id] ?? 0;
      const outBps = p.perAppOut[id] ?? 0;
      const bps = channel === 'inbound' ? inBps : channel === 'outbound' ? outBps : inBps + outBps;
      if (bps <= 0) continue;
      totals.set(id, (totals.get(id) ?? 0) + (bps / 8) * dtSec);
    }
  }
  return totals;
}
