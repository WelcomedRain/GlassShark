import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  Bell,
  Check,
  ChevronDown,
  Cpu,
  Expand,
  Gauge,
  Globe,
  GripHorizontal,
  Layers,
  Lock,
  Maximize,
  Pencil,
  Plus,
  Radar,
  RotateCcw,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { ActiveTab } from '../types/network';
import { ThemeTokens } from '../types/theme';

export type DashboardTileId =
  | 'toolbar'
  | 'graph'
  | 'map'
  | 'devices'
  | 'speed'
  | 'usage'
  | 'hardware';

export type DashboardWidgetId = Exclude<DashboardTileId, 'toolbar'>;

interface TileRect {
  x: number;
  y: number;
  w: number;
  h: number;
  visible: boolean;
  z: number;
}

type DashboardLayoutMap = Record<DashboardTileId, TileRect>;

interface SavedDashboard {
  id: string;
  name: string;
  layout: DashboardLayoutMap;
  locked: boolean;
}

interface DashboardsStore {
  activeId: string;
  items: SavedDashboard[];
}

type ResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

interface SnapGuide {
  axis: 'x' | 'y';
  pos: number;
}

interface DashboardWorkspaceProps {
  tokens: ThemeTokens;
  unreadAlertsCount: number;
  onActiveDashboardChange?: (dashboardId: string) => void;
  onExpandToGraph: () => void;
  onExpandToTab: (tab: ActiveTab) => void;
  onSwitchToFocus: () => void;
  onOpenAlerts: () => void;
  renderWidget: (widgetId: DashboardWidgetId) => React.ReactNode;
}

const LEGACY_STORAGE_KEY = 'glassshark_dashboard_layout_v1';
const LEGACY_LOCK_KEY = 'glassshark_dashboard_locked_v1';
const DASHBOARDS_STORAGE_KEY = 'glassshark_dashboards_v1';
const OUTER_MARGIN = 0;
const GUTTER = 4;
const SNAP_THRESHOLD = 12;
const ELECTRON_TITLEBAR_H = 32;

const WIDGET_META: {
  id: DashboardWidgetId;
  tab: ActiveTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: 'graph', tab: 'graph', label: 'Graph', icon: Activity },
  { id: 'map', tab: 'map', label: 'Map', icon: Globe },
  { id: 'devices', tab: 'scanner', label: 'Devices', icon: Radar },
  // The widget is the speed test and its id is saved in user dashboards, so
  // only the tab it expands to changed.
  { id: 'speed', tab: 'performance', label: 'Speed', icon: Gauge },
  { id: 'usage', tab: 'usage', label: 'Usage', icon: BarChart3 },
  { id: 'hardware', tab: 'hardware', label: 'Hardware', icon: Cpu },
];

const MIN_DIMS: Record<DashboardTileId, { w: number; h: number }> = {
  toolbar: { w: 360, h: 40 },
  graph: { w: 280, h: 160 },
  map: { w: 240, h: 160 },
  devices: { w: 240, h: 160 },
  speed: { w: 240, h: 200 },
  usage: { w: 240, h: 180 },
  hardware: { w: 240, h: 200 },
};

function buildDefaultLayout(canvasW: number, canvasH: number): DashboardLayoutMap {
  const W = Math.max(820, Math.floor(canvasW));
  const H = Math.max(540, Math.floor(canvasH));
  const innerW = W - OUTER_MARGIN * 2;
  const barH = 42;
  const bodyTop = OUTER_MARGIN + barH + GUTTER;
  const bodyH = Math.max(420, H - bodyTop - OUTER_MARGIN);

  const row1H = Math.round((bodyH - GUTTER) * 0.54);
  const row2H = bodyH - GUTTER - row1H;
  const row2Y = bodyTop + row1H + GUTTER;

  // Row 1: Map (36%) | Hardware (34%) | Speed (30%)
  const r1Avail = innerW - GUTTER * 2;
  const mapW = Math.round(r1Avail * 0.36);
  const hwW = Math.round(r1Avail * 0.34);
  const speedW = r1Avail - mapW - hwW;

  // Row 2: Graph (46%) | Devices (28%) | Usage (26%)
  const r2Avail = innerW - GUTTER * 2;
  const graphW = Math.round(r2Avail * 0.46);
  const devW = Math.round(r2Avail * 0.28);
  const usageW = r2Avail - graphW - devW;

  return {
    toolbar: { x: OUTER_MARGIN, y: OUTER_MARGIN, w: innerW, h: barH, visible: true, z: 20 },
    map: { x: OUTER_MARGIN, y: bodyTop, w: mapW, h: row1H, visible: true, z: 2 },
    hardware: {
      x: OUTER_MARGIN + mapW + GUTTER,
      y: bodyTop,
      w: hwW,
      h: row1H,
      visible: true,
      z: 3,
    },
    speed: {
      x: OUTER_MARGIN + mapW + GUTTER + hwW + GUTTER,
      y: bodyTop,
      w: speedW,
      h: row1H,
      visible: true,
      z: 4,
    },
    graph: { x: OUTER_MARGIN, y: row2Y, w: graphW, h: row2H, visible: true, z: 1 },
    devices: {
      x: OUTER_MARGIN + graphW + GUTTER,
      y: row2Y,
      w: devW,
      h: row2H,
      visible: true,
      z: 5,
    },
    usage: {
      x: OUTER_MARGIN + graphW + GUTTER + devW + GUTTER,
      y: row2Y,
      w: usageW,
      h: row2H,
      visible: true,
      z: 6,
    },
  };
}

function normalizeLayoutMap(
  raw: Partial<DashboardLayoutMap> | null | undefined,
  canvasW: number,
  canvasH: number
): DashboardLayoutMap {
  const fallback = buildDefaultLayout(canvasW, canvasH);
  if (!raw || typeof raw !== 'object') return fallback;
  const merged = { ...fallback };
  (Object.keys(fallback) as DashboardTileId[]).forEach((id) => {
    const entry = raw[id];
    if (
      entry &&
      typeof entry.x === 'number' &&
      typeof entry.y === 'number' &&
      typeof entry.w === 'number' &&
      typeof entry.h === 'number' &&
      Number.isFinite(entry.x) &&
      Number.isFinite(entry.y) &&
      Number.isFinite(entry.w) &&
      Number.isFinite(entry.h)
    ) {
      const min = MIN_DIMS[id];
      merged[id] = {
        x: Math.max(0, Math.round(entry.x)),
        y: Math.max(0, Math.round(entry.y)),
        w: Math.max(min.w, Math.round(entry.w)),
        h: Math.max(min.h, Math.round(entry.h)),
        visible: id === 'toolbar' ? true : entry.visible !== false,
        z: typeof entry.z === 'number' ? entry.z : fallback[id].z,
      };
    }
  });
  return merged;
}

function loadDashboardsStore(canvasW: number, canvasH: number): DashboardsStore {
  try {
    const raw = window.localStorage.getItem(DASHBOARDS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DashboardsStore>;
      if (Array.isArray(parsed.items) && parsed.items.length > 0) {
        const items: SavedDashboard[] = parsed.items
          .filter((item) => item && typeof item.id === 'string' && typeof item.name === 'string')
          .map((item) => ({
            id: item.id,
            name: item.name.trim() || 'Dashboard',
            layout: normalizeLayoutMap(item.layout, canvasW, canvasH),
            locked: Boolean(item.locked),
          }));
        if (items.length > 0) {
          const activeId = items.some((d) => d.id === parsed.activeId)
            ? (parsed.activeId as string)
            : items[0].id;
          return { activeId, items };
        }
      }
    }
  } catch {
    // fall through to migration / default
  }

  // Seamless migration from single-dashboard storage
  let legacyLayout: Partial<DashboardLayoutMap> | null = null;
  let legacyLocked = false;
  try {
    const rawLegacy = window.localStorage.getItem(LEGACY_STORAGE_KEY);
    if (rawLegacy) legacyLayout = JSON.parse(rawLegacy);
    legacyLocked = window.localStorage.getItem(LEGACY_LOCK_KEY) === '1';
  } catch {
    // ignore
  }

  return {
    activeId: 'default',
    items: [
      {
        id: 'default',
        name: 'Default',
        layout: normalizeLayoutMap(legacyLayout, canvasW, canvasH),
        locked: legacyLocked,
      },
    ],
  };
}

/**
 * Proportionally scales a locked Dashboard layout as a single cohesive unit when the outer OS window
 * is resized. Keeps the detached toolbar at its crisp fixed height while smoothly scaling all tiles.
 */
function scaleLayoutProportionally(
  anchorLayout: DashboardLayoutMap,
  fromW: number,
  fromH: number,
  toW: number,
  toH: number
): DashboardLayoutMap {
  if (fromW < 200 || fromH < 200 || toW < 200 || toH < 200) return anchorLayout;
  const scaleX = toW / fromW;
  const tb = anchorLayout.toolbar;
  const toolbarAtTop = tb.y <= 16;
  const fixedBarH = tb.h;

  const fromBodyTop = toolbarAtTop ? tb.y + fixedBarH + GUTTER : 0;
  const fromBodyH = Math.max(120, fromH - fromBodyTop);
  const toBodyH = Math.max(120, toH - fromBodyTop);
  const bodyScaleY = toBodyH / fromBodyH;
  const fullScaleY = toH / fromH;

  const next = { ...anchorLayout };
  (Object.keys(anchorLayout) as DashboardTileId[]).forEach((id) => {
    const r = anchorLayout[id];
    const min = MIN_DIMS[id];
    if (id === 'toolbar') {
      const scaledX = Math.max(0, Math.round(r.x * scaleX));
      const scaledW = Math.max(min.w, Math.min(toW - scaledX, Math.round(r.w * scaleX)));
      const scaledY = toolbarAtTop
        ? r.y
        : Math.max(0, Math.min(toH - fixedBarH, Math.round(r.y * fullScaleY)));
      next[id] = {
        ...r,
        x: scaledX,
        y: scaledY,
        w: scaledW,
        h: fixedBarH,
      };
      return;
    }

    const scaledX = Math.max(0, Math.round(r.x * scaleX));
    const scaledW = Math.max(min.w, Math.min(toW - scaledX, Math.round(r.w * scaleX)));
    let scaledY: number;
    let scaledH: number;
    if (toolbarAtTop && r.y >= fromBodyTop - 4) {
      scaledY = Math.round(fromBodyTop + (r.y - fromBodyTop) * bodyScaleY);
      scaledH = Math.max(min.h, Math.round(r.h * bodyScaleY));
    } else {
      scaledY = Math.round(r.y * fullScaleY);
      scaledH = Math.max(min.h, Math.round(r.h * fullScaleY));
    }
    scaledY = Math.max(0, Math.min(toH - min.h, scaledY));
    scaledH = Math.max(min.h, Math.min(toH - scaledY, scaledH));

    next[id] = {
      ...r,
      x: scaledX,
      y: scaledY,
      w: scaledW,
      h: scaledH,
    };
  });
  return next;
}

export const DashboardWorkspace: React.FC<DashboardWorkspaceProps> = ({
  tokens,
  unreadAlertsCount,
  onActiveDashboardChange,
  onExpandToGraph,
  onExpandToTab,
  onSwitchToFocus,
  onOpenAlerts,
  renderWidget,
}) => {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const initialW = typeof window !== 'undefined' ? window.innerWidth : 1440;
  const initialH = typeof window !== 'undefined' ? Math.max(540, window.innerHeight - ELECTRON_TITLEBAR_H) : 860;

  const [canvasSize, setCanvasSize] = useState(() => ({ w: initialW, h: initialH }));
  const [store, setStore] = useState<DashboardsStore>(() =>
    loadDashboardsStore(initialW, initialH)
  );
  const [activeTileId, setActiveTileId] = useState<DashboardTileId | null>(null);
  const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([]);
  const [lockedHintVisible, setLockedHintVisible] = useState(false);
  const lockedHintTimerRef = useRef<number | null>(null);

  const flashLockedHint = useCallback(() => {
    setLockedHintVisible(true);
    if (lockedHintTimerRef.current !== null) {
      window.clearTimeout(lockedHintTimerRef.current);
    }
    lockedHintTimerRef.current = window.setTimeout(() => {
      setLockedHintVisible(false);
      lockedHintTimerRef.current = null;
    }, 2200);
  }, []);

  // Dashboard switcher dropdown state
  const [menuOpen, setMenuOpen] = useState(false);
  const [creatingNew, setCreatingNew] = useState(false);
  const [newDashName, setNewDashName] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const activeDashboard =
    store.items.find((d) => d.id === store.activeId) ?? store.items[0];
  const layout = activeDashboard.layout;
  const isLocked = activeDashboard.locked;

  // Drift-free anchor for proportional unit scaling when Locked, plus a short
  // transition guard so programmatic Electron window resizes (entering Dashboard,
  // switching Dashboards, or Fit Window) NEVER distort a saved Dashboard's tile sizes!
  const unitAnchorRef = useRef<{
    dashId: string;
    w: number;
    h: number;
    layout: DashboardLayoutMap;
  } | null>(null);
  const suppressScaleUntilRef = useRef<number>(Date.now() + 350);

  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const isLockedRef = useRef(isLocked);
  isLockedRef.current = isLocked;
  const activeIdRef = useRef(activeDashboard.id);
  activeIdRef.current = activeDashboard.id;

  const interactionRef = useRef<{
    id: DashboardTileId;
    kind: 'drag' | 'resize';
    dir?: ResizeDir;
    startClientX: number;
    startClientY: number;
    orig: TileRect;
  } | null>(null);

  // Persist dashboards store
  useEffect(() => {
    try {
      window.localStorage.setItem(DASHBOARDS_STORAGE_KEY, JSON.stringify(store));
    } catch {
      // ignore
    }
  }, [store]);

  // Notify parent / Electron whenever active dashboard changes so per-dashboard window bounds sync
  useEffect(() => {
    onActiveDashboardChange?.(activeDashboard.id);
  }, [activeDashboard.id, onActiveDashboardChange]);

  // Close dashboard menu on outside click
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
        setCreatingNew(false);
        setRenamingId(null);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [menuOpen]);

  // Reset proportional scaling anchor & briefly suppress scaling whenever switching dashboards
  // so Electron's async windowSetViewMode resize never rescales the incoming Dashboard's saved tiles!
  useEffect(() => {
    suppressScaleUntilRef.current = Date.now() + 350;
    unitAnchorRef.current = null;
  }, [activeDashboard.id]);

  // Capture fresh anchor when user toggles Lock ON while settled
  useEffect(() => {
    if (isLocked && Date.now() >= suppressScaleUntilRef.current) {
      unitAnchorRef.current = {
        dashId: activeDashboard.id,
        w: canvasSize.w,
        h: canvasSize.h,
        layout: layoutRef.current,
      };
    } else if (!isLocked) {
      unitAnchorRef.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLocked]);

  const updateActiveLayout = useCallback(
    (updater: (prev: DashboardLayoutMap) => DashboardLayoutMap) => {
      setStore((prev) => ({
        ...prev,
        items: prev.items.map((item) =>
          item.id === prev.activeId ? { ...item, layout: updater(item.layout) } : item
        ),
      }));
    },
    []
  );

  // Measure canvas & apply proportional unit scaling ONLY on genuine user window resizes while Locked
  useEffect(() => {
    const el = canvasRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const nextW = Math.max(420, Math.floor(el.clientWidth));
      const nextH = Math.max(260, Math.floor(el.clientHeight));

      setCanvasSize((prev) => {
        if (prev.w === nextW && prev.h === nextH) return prev;

        // Ignore programmatic Electron window transitions (mode switch, dashboard switch, Fit Window)
        if (Date.now() < suppressScaleUntilRef.current) {
          unitAnchorRef.current = isLockedRef.current
            ? {
                dashId: activeIdRef.current,
                w: nextW,
                h: nextH,
                layout: layoutRef.current,
              }
            : null;
          return { w: nextW, h: nextH };
        }

        if (isLockedRef.current) {
          if (
            !unitAnchorRef.current ||
            unitAnchorRef.current.dashId !== activeIdRef.current
          ) {
            unitAnchorRef.current = {
              dashId: activeIdRef.current,
              w: prev.w,
              h: prev.h,
              layout: layoutRef.current,
            };
          }
          const anchor = unitAnchorRef.current;
          const scaled = scaleLayoutProportionally(
            anchor.layout,
            anchor.w,
            anchor.h,
            nextW,
            nextH
          );
          updateActiveLayout(() => scaled);
        }

        return { w: nextW, h: nextH };
      });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [updateActiveLayout]);

  const bringToFront = useCallback(
    (id: DashboardTileId) => {
      updateActiveLayout((prev) => {
        const maxZ = Math.max(...Object.values(prev).map((t) => t.z));
        if (prev[id].z === maxZ && maxZ > 1) return prev;
        return {
          ...prev,
          [id]: { ...prev[id], z: maxZ + 1 },
        };
      });
    },
    [updateActiveLayout]
  );

  const collectSnapTargets = useCallback(
    (excludeId: DashboardTileId) => {
      const xTargets: number[] = [OUTER_MARGIN, canvasSize.w - OUTER_MARGIN];
      const yTargets: number[] = [OUTER_MARGIN, canvasSize.h - OUTER_MARGIN];

      (Object.keys(layoutRef.current) as DashboardTileId[]).forEach((otherId) => {
        if (otherId === excludeId) return;
        const o = layoutRef.current[otherId];
        if (!o.visible) return;
        xTargets.push(o.x, o.x + o.w, o.x - GUTTER, o.x + o.w + GUTTER);
        yTargets.push(o.y, o.y + o.h, o.y - GUTTER, o.y + o.h + GUTTER);
      });
      return { xTargets, yTargets };
    },
    [canvasSize.w, canvasSize.h]
  );

  const findNearestSnap = (val: number, targets: number[]): number | null => {
    let best: number | null = null;
    let bestDist = SNAP_THRESHOLD + 1;
    for (const t of targets) {
      const d = Math.abs(val - t);
      if (d < bestDist) {
        bestDist = d;
        best = t;
      }
    }
    return best;
  };

  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      const active = interactionRef.current;
      if (!active) return;

      const dx = e.clientX - active.startClientX;
      const dy = e.clientY - active.startClientY;
      const { id, kind, dir, orig } = active;
      const min = MIN_DIMS[id];
      const { xTargets, yTargets } = collectSnapTargets(id);
      const guides: SnapGuide[] = [];

      if (kind === 'drag') {
        const maxX = Math.max(0, canvasSize.w - Math.min(orig.w, canvasSize.w));
        const maxY = Math.max(0, canvasSize.h - Math.min(orig.h, canvasSize.h));
        let nextX = Math.max(0, Math.min(maxX, orig.x + dx));
        let nextY = Math.max(0, Math.min(maxY, orig.y + dy));

        const snapLeft = findNearestSnap(nextX, xTargets);
        const snapRight = findNearestSnap(nextX + orig.w, xTargets);
        if (
          snapLeft !== null &&
          (snapRight === null ||
            Math.abs(nextX - snapLeft) <= Math.abs(nextX + orig.w - snapRight))
        ) {
          nextX = snapLeft;
          guides.push({ axis: 'x', pos: snapLeft });
        } else if (snapRight !== null) {
          nextX = snapRight - orig.w;
          guides.push({ axis: 'x', pos: snapRight });
        }

        const snapTop = findNearestSnap(nextY, yTargets);
        const snapBottom = findNearestSnap(nextY + orig.h, yTargets);
        if (
          snapTop !== null &&
          (snapBottom === null ||
            Math.abs(nextY - snapTop) <= Math.abs(nextY + orig.h - snapBottom))
        ) {
          nextY = snapTop;
          guides.push({ axis: 'y', pos: snapTop });
        } else if (snapBottom !== null) {
          nextY = snapBottom - orig.h;
          guides.push({ axis: 'y', pos: snapBottom });
        }

        setSnapGuides(guides);
        updateActiveLayout((prev) => ({
          ...prev,
          [id]: {
            ...prev[id],
            x: Math.max(0, Math.round(nextX)),
            y: Math.max(0, Math.round(nextY)),
          },
        }));
      } else if (kind === 'resize' && dir) {
        let left = orig.x;
        let top = orig.y;
        let right = orig.x + orig.w;
        let bottom = orig.y + orig.h;

        if (dir.includes('e')) {
          right = Math.max(left + min.w, Math.min(canvasSize.w, right + dx));
          const snapped = findNearestSnap(right, xTargets);
          if (snapped !== null && snapped >= left + min.w) {
            right = snapped;
            guides.push({ axis: 'x', pos: snapped });
          }
        }
        if (dir.includes('w')) {
          left = Math.min(right - min.w, Math.max(0, left + dx));
          const snapped = findNearestSnap(left, xTargets);
          if (snapped !== null && snapped <= right - min.w) {
            left = snapped;
            guides.push({ axis: 'x', pos: snapped });
          }
        }
        if (dir.includes('s')) {
          bottom = Math.max(top + min.h, Math.min(canvasSize.h, bottom + dy));
          const snapped = findNearestSnap(bottom, yTargets);
          if (snapped !== null && snapped >= top + min.h) {
            bottom = snapped;
            guides.push({ axis: 'y', pos: snapped });
          }
        }
        if (dir.includes('n')) {
          top = Math.min(bottom - min.h, Math.max(0, top + dy));
          const snapped = findNearestSnap(top, yTargets);
          if (snapped !== null && snapped <= bottom - min.h) {
            top = snapped;
            guides.push({ axis: 'y', pos: snapped });
          }
        }

        setSnapGuides(guides);
        updateActiveLayout((prev) => ({
          ...prev,
          [id]: {
            ...prev[id],
            x: Math.round(left),
            y: Math.round(top),
            w: Math.round(right - left),
            h: Math.round(bottom - top),
          },
        }));
      }
    };

    const handlePointerUp = () => {
      if (!interactionRef.current) return;
      interactionRef.current = null;
      setActiveTileId(null);
      setSnapGuides([]);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [canvasSize.w, canvasSize.h, collectSnapTargets, updateActiveLayout]);

  const startDrag = (id: DashboardTileId, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    if (isLocked) {
      flashLockedHint();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    bringToFront(id);
    setActiveTileId(id);
    interactionRef.current = {
      id,
      kind: 'drag',
      startClientX: e.clientX,
      startClientY: e.clientY,
      orig: { ...layoutRef.current[id] },
    };
  };

  const startResize = (id: DashboardTileId, dir: ResizeDir, e: React.PointerEvent) => {
    if (isLocked || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    bringToFront(id);
    setActiveTileId(id);
    interactionRef.current = {
      id,
      kind: 'resize',
      dir,
      startClientX: e.clientX,
      startClientY: e.clientY,
      orig: { ...layoutRef.current[id] },
    };
  };

  const handleToggleLock = () => {
    setStore((prev) => ({
      ...prev,
      items: prev.items.map((item) =>
        item.id === prev.activeId ? { ...item, locked: !item.locked } : item
      ),
    }));
  };

  const handleResetLayout = () => {
    const fresh = buildDefaultLayout(canvasSize.w, canvasSize.h);
    // Preserve which widgets are currently visible if user created a custom subset
    const next = { ...fresh };
    (Object.keys(fresh) as DashboardTileId[]).forEach((id) => {
      if (id !== 'toolbar') {
        next[id] = { ...fresh[id], visible: layout[id].visible };
      }
    });
    updateActiveLayout(() => next);
    if (isLocked) {
      unitAnchorRef.current = {
        dashId: activeDashboard.id,
        w: canvasSize.w,
        h: canvasSize.h,
        layout: next,
      };
    }
  };

  // Snap the native OS window tightly around the exact perimeter of all visible Dashboard tiles (zero margins)
  const handleFitWindowToPerimeter = () => {
    const visibleTiles = (Object.keys(layout) as DashboardTileId[])
      .map((id) => ({ id, rect: layout[id] }))
      .filter((t) => t.rect.visible);
    if (visibleTiles.length === 0) return;

    const minX = Math.min(...visibleTiles.map((t) => t.rect.x));
    const minY = Math.min(...visibleTiles.map((t) => t.rect.y));
    const maxX = Math.max(...visibleTiles.map((t) => t.rect.x + t.rect.w));
    const maxY = Math.max(...visibleTiles.map((t) => t.rect.y + t.rect.h));

    const contentW = Math.max(420, Math.round(maxX - minX));
    const contentH = Math.max(260, Math.round(maxY - minY));

    const shifted: DashboardLayoutMap = { ...layout };
    if (minX !== 0 || minY !== 0) {
      (Object.keys(shifted) as DashboardTileId[]).forEach((id) => {
        shifted[id] = {
          ...shifted[id],
          x: Math.max(0, shifted[id].x - minX),
          y: Math.max(0, shifted[id].y - minY),
        };
      });
      updateActiveLayout(() => shifted);
    }

    // Suppress proportional scaling during Electron's Fit Window resize and anchor to exact fitted size
    suppressScaleUntilRef.current = Date.now() + 350;
    if (isLocked) {
      unitAnchorRef.current = {
        dashId: activeDashboard.id,
        w: contentW,
        h: contentH,
        layout: shifted,
      };
    }

    const api = window.glasssharkDesktop;
    if (api && typeof api.windowFitBounds === 'function') {
      api.windowFitBounds(contentW, contentH + ELECTRON_TITLEBAR_H).catch(() => {});
    }
  };

  const toggleWidgetVisibility = (id: DashboardWidgetId) => {
    updateActiveLayout((prev) => {
      const nextVisible = !prev[id].visible;
      const maxZ = Math.max(...Object.values(prev).map((t) => t.z));
      const updated = {
        ...prev,
        [id]: {
          ...prev[id],
          visible: nextVisible,
          z: nextVisible ? maxZ + 1 : prev[id].z,
        },
      };
      if (isLocked) {
        unitAnchorRef.current = {
          dashId: activeDashboard.id,
          w: canvasSize.w,
          h: canvasSize.h,
          layout: updated,
        };
      }
      return updated;
    });
  };

  const handleSelectDashboard = (id: string) => {
    suppressScaleUntilRef.current = Date.now() + 350;
    unitAnchorRef.current = null;
    setStore((prev) => ({ ...prev, activeId: id }));
    setMenuOpen(false);
    setCreatingNew(false);
    setRenamingId(null);
  };

  const handleCreateDashboard = () => {
    const trimmed = newDashName.trim();
    const name = trimmed || `Dashboard ${store.items.length + 1}`;
    const id = `dash_${Date.now().toString(36)}`;
    const nextItem: SavedDashboard = {
      id,
      name,
      layout: buildDefaultLayout(canvasSize.w, canvasSize.h),
      locked: false,
    };
    unitAnchorRef.current = null;
    setStore((prev) => ({
      activeId: id,
      items: [...prev.items, nextItem],
    }));
    setNewDashName('');
    setCreatingNew(false);
    setMenuOpen(false);
  };

  const handleCommitRename = (id: string) => {
    const trimmed = renameDraft.trim();
    if (trimmed) {
      setStore((prev) => ({
        ...prev,
        items: prev.items.map((d) => (d.id === id ? { ...d, name: trimmed } : d)),
      }));
    }
    setRenamingId(null);
  };

  const handleDeleteDashboard = (id: string) => {
    if (store.items.length <= 1) return;
    unitAnchorRef.current = null;
    setStore((prev) => {
      const remaining = prev.items.filter((d) => d.id !== id);
      const nextActive = prev.activeId === id ? remaining[0].id : prev.activeId;
      return { activeId: nextActive, items: remaining };
    });
  };

  const renderResizeHandles = (id: DashboardTileId) => {
    if (isLocked) return null;
    return (
      <>
        <div
          onPointerDown={(e) => startResize(id, 'n', e)}
          className="absolute inset-x-3 -top-1.5 h-3 cursor-ns-resize z-30 touch-none"
        />
        <div
          onPointerDown={(e) => startResize(id, 's', e)}
          className="absolute inset-x-3 -bottom-1.5 h-3 cursor-ns-resize z-30 touch-none"
        />
        <div
          onPointerDown={(e) => startResize(id, 'e', e)}
          className="absolute inset-y-3 -right-1.5 w-3 cursor-ew-resize z-30 touch-none"
        />
        <div
          onPointerDown={(e) => startResize(id, 'w', e)}
          className="absolute inset-y-3 -left-1.5 w-3 cursor-ew-resize z-30 touch-none"
        />
        <div
          onPointerDown={(e) => startResize(id, 'nw', e)}
          className="absolute -top-1.5 -left-1.5 h-4 w-4 cursor-nwse-resize z-40 touch-none"
        />
        <div
          onPointerDown={(e) => startResize(id, 'ne', e)}
          className="absolute -top-1.5 -right-1.5 h-4 w-4 cursor-nesw-resize z-40 touch-none"
        />
        <div
          onPointerDown={(e) => startResize(id, 'sw', e)}
          className="absolute -bottom-1.5 -left-1.5 h-4 w-4 cursor-nesw-resize z-40 touch-none"
        />
        <div
          onPointerDown={(e) => startResize(id, 'se', e)}
          className="group absolute -bottom-1 -right-1 h-5 w-5 cursor-nwse-resize z-40 touch-none flex items-end justify-end p-1"
          title="Drag corner to resize"
        >
          <svg
            viewBox="0 0 10 10"
            className="h-2.5 w-2.5 text-slate-400/80 group-hover:text-sky-500 transition-colors"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          >
            <line x1="3" y1="9" x2="9" y2="3" />
            <line x1="6.5" y1="9" x2="9" y2="6.5" />
          </svg>
        </div>
      </>
    );
  };

  const toolbarRect = layout.toolbar;

  return (
    <div
      ref={canvasRef}
      className={`relative flex-1 min-h-0 w-full overflow-hidden select-none ${tokens.pageBg}`}
      style={{
        backgroundImage: activeTileId
          ? tokens.isDark
            ? 'radial-gradient(rgba(148,163,184,0.16) 1px, transparent 1px)'
            : 'radial-gradient(rgba(15,23,42,0.10) 1px, transparent 1px)'
          : undefined,
        backgroundSize: '20px 20px',
      }}
    >
      {/* Subtle hint banner if user tries to drag a tile while Locked */}
      {lockedHintVisible && (
        <div className="pointer-events-none fixed bottom-4 left-1/2 -translate-x-1/2 z-[80] flex items-center gap-2 rounded-lg border border-amber-500/40 bg-slate-900/95 px-3.5 py-2 text-xs font-medium text-amber-300 shadow-xl backdrop-blur-md">
          <Lock className="h-3.5 w-3.5 shrink-0" />
          <span>Dashboard is locked — click &ldquo;Locked (Unit)&rdquo; on the bar to move or resize tiles</span>
        </div>
      )}

      {/* Magnetic Snap Alignment Guide Lines */}
      {snapGuides.map((g, i) =>
        g.axis === 'x' ? (
          <div
            key={`gx-${i}`}
            className="pointer-events-none absolute inset-y-0 z-50 border-l border-dashed border-sky-500/80"
            style={{ left: g.pos }}
          />
        ) : (
          <div
            key={`gy-${i}`}
            className="pointer-events-none absolute inset-x-0 z-50 border-t border-dashed border-sky-500/80"
            style={{ top: g.pos }}
          />
        )
      )}

      {/* Detached, Draggable & Resizable Dashboard Navigation Bar */}
      <div
        onPointerDown={() => bringToFront('toolbar')}
        style={{
          left: toolbarRect.x,
          top: toolbarRect.y,
          width: toolbarRect.w,
          height: toolbarRect.h,
          zIndex: Math.max(toolbarRect.z, menuOpen ? 60 : toolbarRect.z),
        }}
        className={`absolute flex items-center justify-between gap-2 rounded-xl border px-2.5 shadow-sm backdrop-blur-md transition-shadow ${
          tokens.surface
        } ${activeTileId === 'toolbar' ? 'ring-2 ring-sky-500/60 shadow-lg' : ''}`}
      >
        {renderResizeHandles('toolbar')}

        <div className="flex items-center gap-2 min-w-0">
          {/* Drag Grip */}
          <div
            onPointerDown={(e) => startDrag('toolbar', e)}
            className={`inline-flex items-center shrink-0 ${
              isLocked ? 'cursor-default opacity-50' : 'cursor-grab active:cursor-grabbing'
            }`}
            title={
              isLocked
                ? 'Unlock layout to drag bar or edit individual widgets'
                : 'Drag to move Dashboard bar (snaps to widgets)'
            }
          >
            <GripHorizontal className="h-3.5 w-3.5 text-slate-400" />
          </div>

          {/* Multi-Dashboard Selector Dropdown */}
          <div ref={menuRef} className={`relative pr-2 border-r ${tokens.border} shrink-0`}>
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold tracking-tight hover:bg-slate-100 dark:hover:bg-white/10 transition-colors whitespace-nowrap"
              title="Switch, add, rename, or delete Dashboards"
            >
              <span className="max-w-[130px] truncate">{activeDashboard.name}</span>
              <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
            </button>

            {menuOpen && (
              <div
                onPointerDown={(e) => e.stopPropagation()}
                className={`absolute left-0 top-full mt-1.5 w-64 rounded-xl border p-1.5 shadow-xl z-50 ${tokens.surface}`}
              >
                <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Dashboards ({store.items.length})
                </div>

                <div className="max-h-56 overflow-y-auto space-y-0.5">
                  {store.items.map((item) => {
                    const isCurrent = item.id === activeDashboard.id;
                    const visCount = WIDGET_META.filter((w) => item.layout[w.id]?.visible).length;

                    if (renamingId === item.id) {
                      return (
                        <div key={item.id} className="flex items-center gap-1 px-1.5 py-1">
                          <input
                            type="text"
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') handleCommitRename(item.id);
                              if (e.key === 'Escape') setRenamingId(null);
                            }}
                            autoFocus
                            maxLength={32}
                            className={`flex-1 min-w-0 rounded border px-2 py-1 text-xs focus:border-sky-500 focus:outline-none ${tokens.inputBg}`}
                          />
                          <button
                            type="button"
                            onClick={() => handleCommitRename(item.id)}
                            className="rounded p-1 text-emerald-600 hover:bg-emerald-500/10"
                            title="Save name"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      );
                    }

                    return (
                      <div
                        key={item.id}
                        className={`group flex items-center justify-between gap-1 rounded-lg px-2 py-1.5 text-xs transition-colors ${
                          isCurrent
                            ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300 font-semibold'
                            : 'hover:bg-slate-100 dark:hover:bg-white/5'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => handleSelectDashboard(item.id)}
                          className="flex flex-1 min-w-0 items-center gap-1.5 text-left"
                        >
                          <Check
                            className={`h-3.5 w-3.5 shrink-0 ${
                              isCurrent ? 'opacity-100 text-sky-500' : 'opacity-0'
                            }`}
                          />
                          <span className="truncate">{item.name}</span>
                          <span className="ml-auto font-mono text-[10px] text-slate-400">
                            {visCount}
                          </span>
                        </button>

                        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setRenamingId(item.id);
                              setRenameDraft(item.name);
                            }}
                            className="rounded p-1 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
                            title="Rename dashboard"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                          {store.items.length > 1 && (
                            <button
                              type="button"
                              onClick={() => handleDeleteDashboard(item.id)}
                              className="rounded p-1 text-slate-400 hover:bg-red-500/15 hover:text-red-600 dark:hover:text-red-400"
                              title="Delete dashboard"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className={`mt-1.5 pt-1.5 border-t ${tokens.border}`}>
                  {creatingNew ? (
                    <div className="flex items-center gap-1 px-1">
                      <input
                        type="text"
                        value={newDashName}
                        onChange={(e) => setNewDashName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleCreateDashboard();
                          if (e.key === 'Escape') {
                            setCreatingNew(false);
                            setNewDashName('');
                          }
                        }}
                        placeholder="Dashboard name..."
                        autoFocus
                        maxLength={32}
                        className={`flex-1 min-w-0 rounded border px-2 py-1 text-xs focus:border-sky-500 focus:outline-none ${tokens.inputBg}`}
                      />
                      <button
                        type="button"
                        onClick={handleCreateDashboard}
                        className="rounded-md bg-sky-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-sky-500"
                      >
                        Add
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setCreatingNew(true)}
                      className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-sky-600 hover:bg-sky-500/10 dark:text-sky-400 transition-colors"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add Dashboard
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      handleResetLayout();
                      setMenuOpen(false);
                    }}
                    className="mt-0.5 flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-white/5 dark:hover:text-slate-200 transition-colors"
                    title="Reset this dashboard's widget arrangement back to the default layout"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Reset Layout
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Widget Visibility Toggles */}
          <div className="flex items-center gap-1 overflow-x-auto">
            {WIDGET_META.map((w) => {
              const Icon = w.icon;
              const isVis = layout[w.id].visible;
              return (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => toggleWidgetVisibility(w.id)}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium whitespace-nowrap transition-colors ${
                    isVis
                      ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/30'
                      : 'text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-white/5 border border-transparent'
                  }`}
                  title={isVis ? `Hide ${w.label} widget` : `Show ${w.label} widget`}
                >
                  <Icon className="h-3 w-3" />
                  <span className="hidden lg:inline">{w.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleToggleLock}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium whitespace-nowrap transition-colors ${
              isLocked
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                : `${tokens.border} text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/5`
            }`}
            title={
              isLocked
                ? 'Unit Lock ON: resizing the outer window scales all widgets together proportionally. Click to unlock and edit individual widgets.'
                : 'Unlocked: drag & resize individual widgets freely. Click to lock as a single proportional unit.'
            }
          >
            {isLocked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
            <span className="hidden md:inline">{isLocked ? 'Locked (Unit)' : 'Unlocked'}</span>
          </button>

          <button
            type="button"
            onClick={handleFitWindowToPerimeter}
            className={`inline-flex items-center gap-1 rounded-md border ${tokens.border} px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/5 whitespace-nowrap transition-colors`}
            title="Snap window tightly around the Dashboard's exact perimeter (zero margins)"
          >
            <Maximize className="h-3 w-3" />
            <span className="hidden md:inline">Fit Window</span>
          </button>

          <button
            type="button"
            onClick={onOpenAlerts}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium whitespace-nowrap transition-colors ${
              unreadAlertsCount > 0
                ? 'border-red-500/40 bg-red-500/10 text-red-600 hover:bg-red-500/20 dark:text-red-400'
                : `${tokens.border} text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/5`
            }`}
            title="Open Security Alerts"
          >
            <Bell className="h-3 w-3" />
            {unreadAlertsCount > 0 && (
              <span className="font-mono font-semibold tabular-nums">{unreadAlertsCount}</span>
            )}
          </button>

          <button
            type="button"
            onClick={onSwitchToFocus}
            className={`inline-flex items-center gap-1 rounded-md border ${tokens.border} px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/5 whitespace-nowrap transition-colors`}
            title="Switch to single-widget Focus mode"
          >
            <Layers className="h-3 w-3" />
            Focus
          </button>

          <button
            type="button"
            onClick={onExpandToGraph}
            className="inline-flex items-center gap-1 rounded-md bg-sky-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-sky-500 whitespace-nowrap transition-colors"
            title="Switch to Normal view (Graph page)"
          >
            <Expand className="h-3 w-3" />
            Normal
          </button>
        </div>
      </div>

      {/* The 6 Snapping, Resizable Focus Widget Tiles (sans individual navigation bars) */}
      {WIDGET_META.map((meta) => {
        const rect = layout[meta.id];
        if (!rect.visible) return null;
        const Icon = meta.icon;
        const isActive = activeTileId === meta.id;

        return (
          <section
            key={meta.id}
            onPointerDown={() => bringToFront(meta.id)}
            style={{
              left: rect.x,
              top: rect.y,
              width: rect.w,
              height: rect.h,
              zIndex: rect.z,
            }}
            className={`absolute flex flex-col rounded-xl border shadow-xs transition-shadow ${
              tokens.surface
            } ${isActive ? 'ring-2 ring-sky-500/60 shadow-xl' : ''}`}
          >
            {renderResizeHandles(meta.id)}

            {/* Inner rounded wrapper clips content cleanly without clipping the outer 8 resize handles */}
            <div className="flex flex-1 min-h-0 flex-col overflow-hidden rounded-xl">
              {/* Ultra-slim drag handle strip (no navigation bar) */}
              <div
                onPointerDown={(e) => startDrag(meta.id, e)}
                className={`flex items-center justify-between gap-2 border-b ${tokens.border} ${
                  tokens.headerBg
                } px-2.5 py-1 shrink-0 touch-none ${
                  isLocked ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'
                }`}
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  {!isLocked && <GripHorizontal className="h-3 w-3 text-slate-400 shrink-0" />}
                  <Icon className="h-3.5 w-3.5 text-sky-500 shrink-0" />
                  <span className="text-[11px] font-semibold tracking-tight truncate">
                    {meta.label}
                  </span>
                </div>

                <div
                  className="flex items-center gap-0.5 shrink-0"
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => onExpandToTab(meta.tab)}
                    className="rounded p-0.5 text-slate-400 hover:bg-slate-200/70 hover:text-sky-600 dark:hover:bg-white/10 dark:hover:text-sky-400 transition-colors"
                    title={`Open full ${meta.label} page`}
                    aria-label={`Open full ${meta.label} page`}
                  >
                    <Expand className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleWidgetVisibility(meta.id)}
                    className="rounded p-0.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200 transition-colors"
                    title={`Hide ${meta.label} widget`}
                    aria-label={`Hide ${meta.label} widget`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              </div>

              {/* Live Focus Widget Content */}
              <div className="flex flex-1 min-h-0 flex-col overflow-hidden select-text">
                {renderWidget(meta.id)}
              </div>
            </div>
          </section>
        );
      })}
    </div>
  );
};
