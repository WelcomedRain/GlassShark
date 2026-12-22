'use strict';

/**
 * How hard the busiest drive is working, from Windows' raw disk counters.
 *
 * Why not the `_Total` row, which is one lookup instead of a loop: `_Total`
 * averages across every physical disk. On the six-drive machine this was built
 * on, C: at 10.4% busy read as 1.7% overall, and one drive completely pegged
 * would read as about 17%. A pegged drive is exactly what someone looking at
 * this is trying to find, so each drive is worked out separately and the
 * highest one is reported.
 *
 * Why idle time rather than "% Disk Time": the latter counts overlapping
 * requests more than once and climbs past 100. Time not idle cannot.
 *
 * Both readings are deltas between two polls. The counters are cumulative, so
 * one sample on its own says nothing and yields null.
 */

const finite = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));

/**
 * @param {Map<string, {idle:number, base:number, queue:number, ts:number}>|null} prev
 * @param {Array<{name:string, idle:number, base:number, queue:number, ts:number}>} rows
 * @returns {{ busyPct: number|null, queue: number|null, next: Map }}
 */
function diskActivity(prev, rows) {
  const next = new Map();
  let busyPct = null;
  let queue = null;

  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || !row.name || row.name === '_Total') continue;
    if (![row.idle, row.base, row.queue, row.ts].every(finite)) continue;
    const cur = {
      idle: Number(row.idle),
      base: Number(row.base),
      queue: Number(row.queue),
      ts: Number(row.ts),
    };
    next.set(row.name, cur);

    const was = prev ? prev.get(row.name) : null;
    if (!was) continue;

    // Going backwards means the counters were reset or the drive was
    // reattached. The next poll will have a sound pair to compare.
    const dBase = cur.base - was.base;
    const dIdle = cur.idle - was.idle;
    if (dBase > 0 && dIdle >= 0) {
      const busy = Math.min(100, Math.max(0, 100 * (1 - dIdle / dBase)));
      if (busyPct === null || busy > busyPct) busyPct = busy;
    }

    const dTs = cur.ts - was.ts;
    const dQueue = cur.queue - was.queue;
    if (dTs > 0 && dQueue >= 0) {
      const q = dQueue / dTs;
      if (queue === null || q > queue) queue = q;
    }
  }

  return {
    busyPct: busyPct === null ? null : Math.round(busyPct * 10) / 10,
    queue: queue === null ? null : Math.round(queue * 100) / 100,
    next,
  };
}

module.exports = { diskActivity };
