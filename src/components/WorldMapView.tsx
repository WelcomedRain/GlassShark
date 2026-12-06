import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  geoGraticule10,
  geoInterpolate,
  geoMercator,
  geoPath,
} from 'd3-geo';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Globe,
  MapPin,
  Maximize2,
  Minimize2,
  Minus,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  Plus,
  RotateCcw,
  ShieldAlert,
  ShieldBan,
  ShieldCheck,
} from 'lucide-react';
import { feature, mesh } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import countriesAtlas from 'world-atlas/countries-50m.json';
import {
  getCountryGeo,
  HOME_LOCATIONS,
  ISO_NUMERIC_TO_ALPHA2,
} from '../data/worldGeoData';
import { usePersistentState } from '../hooks/usePersistentState';
import { NetworkApp, RemoteHost } from '../types/network';
import type { WindowsVpnStatus } from '../types/desktop';
import { ThemeTokens } from '../types/theme';
import { formatBytes, formatSpeed, useSpeedUnit } from '../utils/format';
import { explainAppImpact, explainAppThreat } from '../utils/threatExplainer';

interface WorldMapViewProps {
  apps: NetworkApp[];
  isPaused: boolean;
  tokens: ThemeTokens;
  isFocusMode?: boolean;
  vpnStatus?: WindowsVpnStatus;
  onTogglePause: () => void;
  onToggleAppBlock: (appId: string) => void;
  onToggleHostBlock: (appId: string, hostId: string) => void;
  onAddIpRule: (ip: string, note: string) => void;
  onInspectApp: (appId: string) => void;
}

type MapFilterMode = 'active' | 'flagged' | 'all';

interface GeoConnection {
  host: RemoteHost;
  app: NetworkApp;
  isBlocked: boolean;
  isFlagged: boolean;
  isVpn: boolean;
  lon: number;
  lat: number;
  city: string;
}

interface CountryAggregate {
  code: string;
  countryCode: string;
  name: string;
  city: string;
  lon: number;
  lat: number;
  connections: GeoConnection[];
  inBps: number;
  outBps: number;
  totalBytes: number;
  flaggedCount: number;
  blockedCount: number;
  activeCount: number;
  vpnCount: number;
}

interface MapTransform {
  scale: number;
  tx: number;
  ty: number;
}

// Decode Natural Earth 50m countries & borders once at module load for crisp 60fps zooming
const worldTopology = countriesAtlas as unknown as Topology<{
  countries: GeometryCollection<{ name: string }>;
}>;
const WORLD_COUNTRY_FEATURES = feature(
  worldTopology,
  worldTopology.objects.countries
).features.filter((f) => String(f.id) !== '010'); // Exclude Antarctica so active regions fill viewport
const WORLD_COUNTRY_BORDERS = mesh(
  worldTopology,
  worldTopology.objects.countries,
  (a, b) => a !== b && String(a.id) !== '010' && String(b.id) !== '010'
);
const WORLD_GRATICULE = geoGraticule10();

const MIN_SCALE = 1;
const MAX_SCALE = 12;

export const WorldMapView: React.FC<WorldMapViewProps> = ({
  apps,
  isPaused,
  tokens,
  isFocusMode = false,
  vpnStatus,
  onTogglePause,
  onToggleAppBlock,
  onToggleHostBlock,
  onAddIpRule,
  onInspectApp,
}) => {
  useSpeedUnit();
  const isElectronDesktop =
    typeof window !== 'undefined' && Boolean(window.glasssharkDesktop);
  const [filterMode, setFilterMode] = usePersistentState<MapFilterMode>(
    'prismwire_map_filter',
    'active'
  );
  const [homeId, setHomeId] = usePersistentState<string>(
    'prismwire_map_home',
    'us-west'
  );
  const [isFullScreen, setIsFullScreen] = useState(false);
  const [fullScreenInspectorOpen, setFullScreenInspectorOpen] = useState(true);
  const [geoIpEnabled, setGeoIpEnabled] = useState(true);

  useEffect(() => {
    const api = window.glasssharkDesktop;
    if (!api || typeof api.geoIpGetEnabled !== 'function') return;
    api.geoIpGetEnabled().then((flag) => setGeoIpEnabled(Boolean(flag))).catch(() => {});
  }, []);

  const handleToggleGeoIp = () => {
    const next = !geoIpEnabled;
    setGeoIpEnabled(next);
    window.glasssharkDesktop?.geoIpSetEnabled?.(next).catch(() => {});
  };
  const [selectedCountryCode, setSelectedCountryCode] = useState<string | null>(null);
  const [hoveredCountryCode, setHoveredCountryCode] = useState<string | null>(null);
  const [hoveredLandName, setHoveredLandName] = useState<string | null>(null);
  const [tooltipPos, setTooltipPos] = useState<{ x: number; y: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  // Smooth pan/zoom transform (relative to base Mercator fit)
  const [transform, setTransform] = useState<MapTransform>({ scale: 1, tx: 0, ty: 0 });
  const transformRef = useRef<MapTransform>(transform);
  transformRef.current = transform;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    origTx: number;
    origTy: number;
    moved: boolean;
  }>({ active: false, startX: 0, startY: 0, origTx: 0, origTy: 0, moved: false });

  const nodeHitTargetsRef = useRef<
    { code: string; x: number; y: number; r: number }[]
  >([]);
  const lastSizeRef = useRef<{ width: number; height: number }>({ width: 800, height: 440 });

  const homeLocation = useMemo(
    () => HOME_LOCATIONS.find((h) => h.id === homeId) ?? HOME_LOCATIONS[0],
    [homeId]
  );

  // Close Full Screen with Escape key
  useEffect(() => {
    if (!isFullScreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setIsFullScreen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isFullScreen]);

  // Reset pan/zoom slightly when toggling fullscreen so viewport stays centered cleanly
  const handleToggleFullScreen = () => {
    setIsFullScreen((prev) => !prev);
    setTransform({ scale: 1, tx: 0, ty: 0 });
  };

  // Clamp translation so user cannot drag the world completely off-screen
  const clampTransform = useCallback((next: MapTransform, width: number, height: number): MapTransform => {
    const s = Math.max(MIN_SCALE, Math.min(MAX_SCALE, next.scale));
    const maxTx = width * 0.45 * s;
    const maxTy = height * 0.45 * s;
    return {
      scale: s,
      tx: Math.max(-maxTx, Math.min(maxTx, next.tx)),
      ty: Math.max(-maxTy, Math.min(maxTy, next.ty)),
    };
  }, []);

  const zoomAtPoint = useCallback(
    (factor: number, clientX?: number, clientY?: number) => {
      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const cx = rect.width / 2;
      const cy = rect.height / 2;
      const px = clientX !== undefined ? clientX - rect.left : cx;
      const py = clientY !== undefined ? clientY - rect.top : cy;

      setTransform((prev) => {
        const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, prev.scale * factor));
        if (nextScale === prev.scale) return prev;
        const ratio = nextScale / prev.scale;
        // Keep the world point beneath (px, py) stationary during zoom
        const nextTx = px - cx - (px - cx - prev.tx) * ratio;
        const nextTy = py - cy - (py - cy - prev.ty) * ratio;
        return clampTransform({ scale: nextScale, tx: nextTx, ty: nextTy }, rect.width, rect.height);
      });
    },
    [clampTransform]
  );

  const resetView = useCallback(() => {
    setTransform({ scale: 1, tx: 0, ty: 0 });
  }, []);

  // Build flat geo connections (exclude private LAN IPs so they never appear on the Global Map!)
  const allConnections = useMemo<GeoConnection[]>(() => {
    const list: GeoConnection[] = [];
    apps.forEach((app) => {
      app.hosts.forEach((host) => {
        const rawCode = (host.countryCode || '').trim().toUpperCase();
        if (!rawCode || rawCode === 'LAN') return;
        const fallbackGeo = getCountryGeo(rawCode, host.country);
        const hasRealCoords =
          typeof host.lat === 'number' &&
          typeof host.lon === 'number' &&
          Number.isFinite(host.lat) &&
          Number.isFinite(host.lon);
        const isBlocked = app.firewallState === 'blocked' || Boolean(host.blocked);
        const isFlagged = Boolean(host.suspicious) || app.riskLevel !== 'safe';
        list.push({
          host,
          app,
          isBlocked,
          isFlagged,
          isVpn: Boolean(host.isVpn),
          lon: hasRealCoords ? (host.lon as number) : fallbackGeo.lon,
          lat: hasRealCoords ? (host.lat as number) : fallbackGeo.lat,
          city: host.city || fallbackGeo.city,
        });
      });
    });
    return list;
  }, [apps]);

  const visibleConnections = useMemo(() => {
    return allConnections.filter((c) => {
      if (filterMode === 'active') return !c.isBlocked;
      if (filterMode === 'flagged') return c.isFlagged;
      return true;
    });
  }, [allConnections, filterMode]);

  // Group by distinct city/hub (not just country!) so multiple US/EU/Asia streams fan out across the map
  const countryAggregates = useMemo<CountryAggregate[]>(() => {
    const map = new Map<string, CountryAggregate>();
    visibleConnections.forEach((c) => {
      const iso = c.host.countryCode.toUpperCase();
      const cityClean = (c.city || '').trim();
      const key = cityClean ? `${iso}:${cityClean.toLowerCase()}` : iso;
      const existing = map.get(key);
      if (existing) {
        existing.connections.push(c);
        existing.inBps += c.isBlocked ? 0 : c.host.inBps;
        existing.outBps += c.isBlocked ? 0 : c.host.outBps;
        existing.totalBytes += c.host.totalBytes;
        if (c.isFlagged && !c.isBlocked) existing.flaggedCount += 1;
        if (c.isVpn && !c.isBlocked) existing.vpnCount += 1;
        if (c.isBlocked) existing.blockedCount += 1;
        else existing.activeCount += 1;
      } else {
        map.set(key, {
          code: key,
          countryCode: iso,
          name: c.host.country,
          city: cityClean || c.host.country,
          lon: c.lon,
          lat: c.lat,
          connections: [c],
          inBps: c.isBlocked ? 0 : c.host.inBps,
          outBps: c.isBlocked ? 0 : c.host.outBps,
          totalBytes: c.host.totalBytes,
          flaggedCount: c.isFlagged && !c.isBlocked ? 1 : 0,
          blockedCount: c.isBlocked ? 1 : 0,
          activeCount: c.isBlocked ? 0 : 1,
          vpnCount: c.isVpn && !c.isBlocked ? 1 : 0,
        });
      }
    });

    return Array.from(map.values()).sort((a, b) => {
      if (a.flaggedCount !== b.flaggedCount) return b.flaggedCount - a.flaggedCount;
      return b.inBps + b.outBps - (a.inBps + a.outBps);
    });
  }, [visibleConnections]);

  const countryAggMap = useMemo(() => {
    const m = new Map<string, CountryAggregate>();
    countryAggregates.forEach((c) => {
      const prev = m.get(c.countryCode);
      if (!prev) {
        m.set(c.countryCode, c);
      } else {
        m.set(c.countryCode, {
          ...prev,
          activeCount: prev.activeCount + c.activeCount,
          flaggedCount: prev.flaggedCount + c.flaggedCount,
          vpnCount: prev.vpnCount + c.vpnCount,
        });
      }
    });
    return m;
  }, [countryAggregates]);

  const activeSelectedCountry = useMemo(() => {
    if (selectedCountryCode) {
      const found = countryAggregates.find((c) => c.code === selectedCountryCode);
      if (found) return found;
    }
    return countryAggregates.find((c) => c.flaggedCount > 0) ?? countryAggregates[0] ?? null;
  }, [countryAggregates, selectedCountryCode]);

  const hoveredCountry = useMemo(
    () =>
      hoveredCountryCode
        ? countryAggregates.find((c) => c.code === hoveredCountryCode) ?? null
        : null,
    [countryAggregates, hoveredCountryCode]
  );

  // Focus & zoom smoothly onto a specific country (used when clicking a row in the bottom table)
  const focusCountryOnMap = useCallback(
    (country: CountryAggregate) => {
      setSelectedCountryCode(country.code);
      const { width, height } = lastSizeRef.current;
      const baseScale = Math.min(width / (2 * Math.PI), height / 3.45) * 1.05;
      const baseProj = geoMercator()
        .scale(baseScale)
        .center([10, 22])
        .translate([width / 2, height / 2]);
      const projected = baseProj([country.lon, country.lat]);
      if (!projected) return;
      const targetScale = Math.max(transformRef.current.scale, 2.4);
      const nextTx = (width / 2 - projected[0]) * targetScale;
      const nextTy = (height / 2 - projected[1]) * targetScale;
      setTransform(clampTransform({ scale: targetScale, tx: nextTx, ty: nextTy }, width, height));
    },
    [clampTransform]
  );

  // Native non-passive wheel listener so wheel zooms map smoothly without scrolling page
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.2 : 1 / 1.2;
      zoomAtPoint(factor, e.clientX, e.clientY);
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [zoomAtPoint, isFullScreen]);

  // High-DPI Natural Earth 50m Canvas Rendering with Pan/Zoom & Geodesic Arcs
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    let rafId = 0;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const startTime = performance.now();

    // Cache static 177-country Mercator base map onto an offscreen canvas so animated frames
    // blit in ~0.1ms at ~20fps instead of re-projecting all 177 polygons 60 times/sec!
    let cachedBaseCanvas: HTMLCanvasElement | null = null;
    let cachedBaseKey = '';
    let lastDrawMs = 0;

    const ensureBaseMap = (
      width: number,
      height: number,
      dpr: number,
      projection: ReturnType<typeof geoMercator>
    ): HTMLCanvasElement => {
      const key = `${width}x${height}x${dpr}`;
      if (cachedBaseCanvas && cachedBaseKey === key) return cachedBaseCanvas;

      const off = document.createElement('canvas');
      off.width = Math.round(width * dpr);
      off.height = Math.round(height * dpr);
      const bctx = off.getContext('2d');
      if (!bctx) return off;

      bctx.save();
      bctx.scale(dpr, dpr);
      const bPathGen = geoPath(projection, bctx);

      // Ocean background
      bctx.fillStyle = tokens.isDark ? '#070D19' : '#E7EEF7';
      bctx.fillRect(0, 0, width, height);

      // Graticule latitude / longitude lines
      bctx.beginPath();
      bPathGen(WORLD_GRATICULE);
      bctx.strokeStyle = tokens.isDark
        ? 'rgba(148, 163, 184, 0.08)'
        : 'rgba(15, 23, 42, 0.07)';
      bctx.lineWidth = 0.8;
      bctx.stroke();

      // Render every country polygon from Natural Earth 50m with semantic fill highlights
      const defaultLandFill = tokens.isDark ? '#162033' : '#F8FAFC';
      const activeCountryFill = tokens.isDark
        ? 'rgba(14, 165, 233, 0.24)'
        : 'rgba(2, 132, 199, 0.16)';
      const vpnCountryFill = tokens.isDark
        ? 'rgba(139, 92, 246, 0.26)'
        : 'rgba(124, 58, 237, 0.18)';
      const flaggedCountryFill = tokens.isDark
        ? 'rgba(239, 68, 68, 0.28)'
        : 'rgba(220, 38, 38, 0.18)';
      const selectedCountryFill = tokens.isDark
        ? 'rgba(56, 189, 248, 0.36)'
        : 'rgba(2, 132, 199, 0.26)';
      const coastStroke = tokens.isDark
        ? 'rgba(148, 163, 184, 0.28)'
        : 'rgba(100, 116, 139, 0.38)';

      for (const feat of WORLD_COUNTRY_FEATURES) {
        const numericId = String(feat.id ?? '');
        const alpha2 = ISO_NUMERIC_TO_ALPHA2[numericId];
        const agg = alpha2 ? countryAggMap.get(alpha2) : undefined;
        const isSelected = Boolean(alpha2 && activeSelectedCountry?.countryCode === alpha2);
        const isHovered = Boolean(alpha2 && hoveredCountry?.countryCode === alpha2);

        bctx.beginPath();
        bPathGen(feat);

        if (agg && agg.flaggedCount > 0) {
          bctx.fillStyle =
            isSelected || isHovered
              ? tokens.isDark
                ? 'rgba(239, 68, 68, 0.42)'
                : 'rgba(220, 38, 38, 0.28)'
              : flaggedCountryFill;
        } else if (agg && agg.vpnCount > 0) {
          bctx.fillStyle = vpnCountryFill;
        } else if (agg && agg.activeCount > 0) {
          bctx.fillStyle = isSelected || isHovered ? selectedCountryFill : activeCountryFill;
        } else {
          bctx.fillStyle = defaultLandFill;
        }
        bctx.fill();

        bctx.strokeStyle = isSelected
          ? agg?.flaggedCount
            ? 'rgba(248, 113, 113, 0.8)'
            : 'rgba(56, 189, 248, 0.8)'
          : coastStroke;
        bctx.lineWidth = isSelected ? 1.25 : 0.65;
        bctx.stroke();
      }

      // Crisp national interior borders
      bctx.beginPath();
      bPathGen(WORLD_COUNTRY_BORDERS);
      bctx.strokeStyle = tokens.isDark
        ? 'rgba(148, 163, 184, 0.22)'
        : 'rgba(100, 116, 139, 0.28)';
      bctx.lineWidth = 0.6;
      bctx.stroke();

      bctx.restore();
      cachedBaseCanvas = off;
      cachedBaseKey = key;
      return off;
    };

    const draw = (nowMs: number) => {
      // Throttle animated overlay to ~20fps (48ms) to keep Dashboard CPU near zero
      if (lastDrawMs > 0 && nowMs - lastDrawMs < 48 && !isPaused && !reducedMotion) {
        rafId = window.requestAnimationFrame(draw);
        return;
      }
      lastDrawMs = nowMs;

      const rect = container.getBoundingClientRect();
      const width = Math.max(320, Math.floor(rect.width));
      const height = Math.max(240, Math.floor(rect.height));
      lastSizeRef.current = { width, height };
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const { scale, tx, ty } = transformRef.current;
      const baseScale = Math.min(width / (2 * Math.PI), height / 3.45) * 1.05;
      const projection = geoMercator()
        .scale(baseScale * scale)
        .center([10, 22])
        .translate([width / 2 + tx, height / 2 + ty]);

      const baseCanvas = ensureBaseMap(width, height, dpr, projection);

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.drawImage(baseCanvas, 0, 0, width, height);

      // Home coordinates
      const homePt = projection([homeLocation.lon, homeLocation.lat]);
      const elapsedSec = isPaused || reducedMotion ? 0.35 : (nowMs - startTime) / 1000;
      const maxCountryBps = Math.max(
        50_000,
        ...countryAggregates.map((c) => c.inBps + c.outBps)
      );

      const hitTargets: { code: string; x: number; y: number; r: number }[] = [];

      // Draw geodesic great-circle arcs & pulsing traffic dots
      countryAggregates.forEach((country, idx) => {
        const targetPt = projection([country.lon, country.lat]);
        if (!targetPt || !homePt) return;
        const [txPos, tyPos] = targetPt;
        const totalBps = country.inBps + country.outBps;
        const isSelected = activeSelectedCountry?.code === country.code;
        const isHovered = hoveredCountryCode === country.code;
        const isFlagged = country.flaggedCount > 0;
        const isVpnHub = !isFlagged && country.vpnCount > 0;
        const isAllBlocked = country.activeCount === 0;

        const baseColor = isAllBlocked
          ? tokens.isDark
            ? 'rgba(148, 163, 184, 0.4)'
            : 'rgba(100, 116, 139, 0.4)'
          : isFlagged
            ? '#EF4444'
            : isVpnHub
              ? '#8B5CF6'
              : tokens.graphColors.inbound;

        const arcWidth = isAllBlocked
          ? 1.2
          : Math.min(3.8, 1.35 + (totalBps / maxCountryBps) * 2.3) +
            (isSelected || isHovered ? 0.75 : 0);

        // True spherical geodesic interpolation between home & destination
        const interp = geoInterpolate(
          [homeLocation.lon, homeLocation.lat],
          [country.lon, country.lat]
        );
        const steps = 42;
        const pts: ([number, number] | null)[] = [];
        for (let s = 0; s <= steps; s++) {
          const geoPt = interp(s / steps);
          pts.push(projection(geoPt));
        }

        ctx.save();
        ctx.strokeStyle = baseColor;
        ctx.globalAlpha = isSelected || isHovered ? 0.96 : isAllBlocked ? 0.48 : 0.72;
        ctx.lineWidth = arcWidth;
        if (isAllBlocked) ctx.setLineDash([4, 4]);

        ctx.beginPath();
        let prevPt: [number, number] | null = null;
        for (const pt of pts) {
          if (!pt) {
            prevPt = null;
            continue;
          }
          // Break line cleanly across antimeridian jump
          if (!prevPt || Math.abs(pt[0] - prevPt[0]) > width * 0.45 * scale) {
            ctx.moveTo(pt[0], pt[1]);
          } else {
            ctx.lineTo(pt[0], pt[1]);
          }
          prevPt = pt;
        }
        ctx.stroke();
        ctx.restore();

        // Animated packet dot gliding smoothly along geodesic path
        if (!isAllBlocked) {
          const outboundDominant = country.outBps > country.inBps;
          const speed = isFlagged ? 0.34 : 0.2 + (totalBps / maxCountryBps) * 0.2;
          const rawT = (elapsedSec * speed + idx * 0.19) % 1;
          const t = outboundDominant ? rawT : 1 - rawT;
          const dotPt = projection(interp(t));
          if (dotPt) {
            ctx.save();
            ctx.beginPath();
            ctx.arc(dotPt[0], dotPt[1], isFlagged ? 3.8 : 3, 0, Math.PI * 2);
            ctx.fillStyle = isFlagged
              ? '#F87171'
              : outboundDominant
                ? '#F59E0B'
                : '#38BDF8';
            ctx.shadowColor = isFlagged ? '#EF4444' : '#38BDF8';
            ctx.shadowBlur = 9;
            ctx.fill();
            ctx.restore();
          }
        }

        // Destination Marker
        const nodeR = Math.min(9, 4.5 + (totalBps / maxCountryBps) * 4);
        hitTargets.push({
          code: country.code,
          x: txPos,
          y: tyPos,
          r: Math.max(15, nodeR + 8),
        });

        if (isSelected || isHovered || isFlagged) {
          ctx.beginPath();
          ctx.arc(txPos, tyPos, nodeR + (isSelected ? 6.5 : 4.5), 0, Math.PI * 2);
          ctx.strokeStyle = isFlagged
            ? 'rgba(239, 68, 68, 0.6)'
            : tokens.isDark
              ? 'rgba(56, 189, 248, 0.65)'
              : 'rgba(2, 132, 199, 0.55)';
          ctx.lineWidth = isSelected ? 2 : 1.3;
          ctx.stroke();
        }

        ctx.beginPath();
        ctx.arc(txPos, tyPos, nodeR, 0, Math.PI * 2);
        ctx.fillStyle = baseColor;
        ctx.fill();
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = tokens.graphColors.nodeRing;
        ctx.stroke();

        // Crisp city/country label
        const labelText =
          scale >= 1.6 || isFullScreen || country.city !== country.name
            ? `${country.city}${isVpnHub ? ' (VPN)' : ''}`
            : country.countryCode;
        ctx.font = '600 10.5px "IBM Plex Mono", monospace';
        const textW = ctx.measureText(labelText).width;
        const lx = txPos + nodeR + 5;
        const ly = tyPos + 3.5;

        // Subtle contrast halo pill behind text for readability at all zoom levels
        ctx.fillStyle = tokens.isDark
          ? 'rgba(7, 13, 25, 0.78)'
          : 'rgba(255, 255, 255, 0.85)';
        ctx.fillRect(lx - 3, ly - 10, textW + 6, 13);

        ctx.fillStyle = isFlagged
          ? tokens.isDark
            ? '#FCA5A5'
            : '#B91C1C'
          : tokens.isDark
            ? '#E2E8F0'
            : '#0F172A';
        ctx.fillText(labelText, lx, ly);
      });

      // Draw Home / Local Host Pin
      if (homePt) {
        const [hx, hy] = homePt;
        ctx.save();
        ctx.beginPath();
        ctx.arc(hx, hy, 11, 0, Math.PI * 2);
        ctx.fillStyle = tokens.isDark
          ? 'rgba(16, 185, 129, 0.22)'
          : 'rgba(5, 150, 105, 0.18)';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(hx, hy, 5.4, 0, Math.PI * 2);
        ctx.fillStyle = '#10B981';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = tokens.graphColors.nodeRing;
        ctx.stroke();

        const homeLabel = `THIS HOST (${homeLocation.city})`;
        ctx.font = '600 10px "Plus Jakarta Sans", sans-serif';
        const hw = ctx.measureText(homeLabel).width;
        ctx.fillStyle = tokens.isDark
          ? 'rgba(7, 13, 25, 0.82)'
          : 'rgba(255, 255, 255, 0.9)';
        ctx.fillRect(hx - hw / 2 - 4, hy + 10, hw + 8, 14);
        ctx.fillStyle = tokens.isDark ? '#6EE7B7' : '#047857';
        ctx.fillText(homeLabel, hx - hw / 2, hy + 20);
        ctx.restore();
      }

      nodeHitTargetsRef.current = hitTargets;
      ctx.restore();

      if (!isPaused && !reducedMotion) {
        rafId = window.requestAnimationFrame(draw);
      }
    };

    rafId = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(rafId);
  }, [
    countryAggregates,
    countryAggMap,
    homeLocation,
    isPaused,
    tokens,
    activeSelectedCountry,
    hoveredCountryCode,
    transform,
    isFullScreen,
    fullScreenInspectorOpen,
  ]);

  // Pointer drag + hover + click handlers
  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      origTx: transformRef.current.tx,
      origTy: transformRef.current.ty,
      moved: false,
    };
    setIsDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (dragStateRef.current.active) {
      const dx = e.clientX - dragStateRef.current.startX;
      const dy = e.clientY - dragStateRef.current.startY;
      if (Math.hypot(dx, dy) > 4) {
        dragStateRef.current.moved = true;
      }
      setTransform((prev) =>
        clampTransform(
          {
            scale: prev.scale,
            tx: dragStateRef.current.origTx + dx,
            ty: dragStateRef.current.origTy + dy,
          },
          rect.width,
          rect.height
        )
      );
      setHoveredCountryCode(null);
      setHoveredLandName(null);
      setTooltipPos(null);
      return;
    }

    // Marker hit test
    const hit = nodeHitTargetsRef.current.find(
      (n) => Math.hypot(n.x - x, n.y - y) <= n.r
    );
    if (hit) {
      setHoveredCountryCode(hit.code);
      setHoveredLandName(null);
      setTooltipPos({ x, y });
    } else {
      setHoveredCountryCode(null);
      setHoveredLandName(null);
      setTooltipPos(null);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragStateRef.current.active) return;
    const wasDrag = dragStateRef.current.moved;
    dragStateRef.current.active = false;
    setIsDragging(false);

    if (!wasDrag) {
      const rect = e.currentTarget.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const hit = nodeHitTargetsRef.current.find(
        (n) => Math.hypot(n.x - x, n.y - y) <= n.r
      );
      if (hit) {
        setSelectedCountryCode(hit.code);
        if (isFullScreen) setFullScreenInspectorOpen(true);
      }
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    zoomAtPoint(1.85, e.clientX, e.clientY);
  };

  // KPI metrics
  const connectedCountriesCount = countryAggregates.filter((c) => c.activeCount > 0).length;
  const activeEndpointsCount = allConnections.filter((c) => !c.isBlocked).length;
  const flaggedForeignCount = allConnections.filter((c) => c.isFlagged && !c.isBlocked).length;
  const topForeignCountry = useMemo(() => {
    const foreign = countryAggregates
      .filter((c) => c.countryCode !== homeLocation.countryCode && c.activeCount > 0)
      .sort((a, b) => b.inBps + b.outBps - (a.inBps + a.outBps));
    return foreign[0] ?? countryAggregates[0] ?? null;
  }, [countryAggregates, homeLocation.countryCode]);

  const maxCountryTotalBps = Math.max(
    1,
    ...countryAggregates.map((c) => c.inBps + c.outBps)
  );

  // Reusable Destination Inspector Panel content
  const inspectorContent = (
    <>
      <div className={`border-b ${tokens.border} px-4 py-3`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <MapPin className="h-4 w-4 text-sky-500 shrink-0" />
            <h2 className="text-sm font-semibold truncate">
              {activeSelectedCountry
                ? `${activeSelectedCountry.city}, ${activeSelectedCountry.countryCode}`
                : 'Destination Inspector'}
            </h2>
          </div>
          {activeSelectedCountry && activeSelectedCountry.flaggedCount > 0 && (
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-600 dark:text-red-400 whitespace-nowrap">
              <ShieldAlert className="h-3.5 w-3.5" />
              {activeSelectedCountry.flaggedCount} Flagged
            </span>
          )}
        </div>
        {activeSelectedCountry && (
          <div className="mt-1 flex items-center gap-3 font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
            <span>{activeSelectedCountry.city}</span>
            <span>·</span>
            <span className="text-sky-600 dark:text-sky-400">
              ↓ {formatSpeed(activeSelectedCountry.inBps)}
            </span>
            <span className="text-amber-600 dark:text-amber-400">
              ↑ {formatSpeed(activeSelectedCountry.outBps)}
            </span>
          </div>
        )}
      </div>

      <div
        className={`flex-1 overflow-y-auto divide-y divide-slate-200/70 dark:divide-white/[0.06] ${
          isFullScreen ? '' : 'max-h-[clamp(280px,52vh,760px)]'
        }`}
      >
        {!activeSelectedCountry || activeSelectedCountry.connections.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
            No endpoints match the current filter. Select a country marker or switch filter to All.
          </div>
        ) : (
          activeSelectedCountry.connections.map(({ host, app, isBlocked, isFlagged }) => {
            const explanation = isFlagged ? explainAppThreat(app) : null;
            const impact = !isFlagged ? explainAppImpact(app) : null;
            return (
              <div
                key={`${app.id}-${host.id}`}
                className={`p-3.5 space-y-2 ${
                  isFlagged && !isBlocked ? 'bg-red-500/[0.04]' : ''
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onInspectApp(app.id)}
                      className="text-xs font-semibold text-slate-900 hover:text-sky-600 dark:text-slate-100 dark:hover:text-sky-400 text-left truncate block"
                    >
                      {app.name}
                    </button>
                    <div className="mt-0.5 font-mono text-[11px] text-slate-600 dark:text-slate-300 truncate">
                      {host.hostname}
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                      {host.ip}:{host.port} · {host.protocol} · {host.asn}
                    </div>
                  </div>

                  <div className="text-right font-mono text-[11px] tabular-nums shrink-0">
                    <div className="inline-flex items-center gap-0.5 text-sky-600 dark:text-sky-400">
                      <ArrowDownLeft className="h-3 w-3" />
                      {formatSpeed(isBlocked ? 0 : host.inBps)}
                    </div>
                    <div className="flex items-center justify-end gap-0.5 text-amber-600 dark:text-amber-400">
                      <ArrowUpRight className="h-3 w-3" />
                      {formatSpeed(isBlocked ? 0 : host.outBps)}
                    </div>
                  </div>
                </div>

                {explanation && !isBlocked && (
                  <div className="rounded-md border border-red-500/25 bg-red-500/[0.06] px-2.5 py-2 text-[11px] leading-relaxed text-slate-700 dark:text-slate-300">
                    <div className="font-semibold text-red-600 dark:text-red-400">
                      {explanation.recommendedLabel}
                    </div>
                    <p className="mt-0.5">{explanation.summary}</p>
                  </div>
                )}

                {impact && (
                  <div
                    className={`rounded-md border px-2.5 py-2 text-[11px] leading-relaxed text-slate-700 dark:text-slate-300 ${
                      impact.safetyTier === 'do-not-block'
                        ? 'border-amber-500/35 bg-amber-500/[0.06] dark:border-amber-400/30 dark:bg-amber-500/[0.08]'
                        : 'border-slate-200 bg-slate-50/80 dark:border-slate-700/80 dark:bg-slate-800/40'
                    }`}
                  >
                    <div
                      className={`font-semibold ${
                        impact.safetyTier === 'do-not-block'
                          ? 'text-amber-800 dark:text-amber-300'
                          : 'text-slate-800 dark:text-slate-100'
                      }`}
                    >
                      {impact.safetyTier === 'do-not-block'
                        ? 'System-critical · Do not block'
                        : impact.safetyTier === 'caution'
                          ? 'Review before blocking'
                          : 'Low impact to block'}
                    </div>
                    <p className="mt-0.5">{impact.ifYouBlock}</p>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  <button
                    type="button"
                    onClick={() => onToggleHostBlock(app.id, host.id)}
                    className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium transition-colors ${
                      host.blocked
                        ? 'border-emerald-600/40 text-emerald-600 hover:bg-emerald-500/10 dark:text-emerald-400'
                        : 'border-red-500/40 text-red-600 hover:bg-red-500/10 dark:text-red-400'
                    }`}
                  >
                    <ShieldBan className="h-3 w-3" />
                    {host.blocked ? 'Unblock Host' : 'Block Host'}
                  </button>

                  <button
                    type="button"
                    onClick={() => onToggleAppBlock(app.id)}
                    className={`rounded border px-2 py-1 text-[11px] font-medium transition-colors ${
                      app.firewallState === 'blocked'
                        ? 'border-emerald-600/40 text-emerald-600 dark:text-emerald-400'
                        : `${tokens.border} text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/5`
                    }`}
                  >
                    {app.firewallState === 'blocked' ? 'Allow App' : 'Block App'}
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      onAddIpRule(
                        host.ip,
                        `Geo-blocked ${host.country} host from World Map`
                      )
                    }
                    className={`rounded border ${tokens.border} px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-white/5`}
                  >
                    Add IP Rule
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </>
  );

  // Shared Map Toolbar
  const mapToolbar = (
    <div
      className={`flex flex-wrap items-center justify-between gap-2.5 border-b ${tokens.border} px-4 py-2.5`}
    >
      <div className="flex flex-wrap items-center gap-2.5">
        {isFullScreen && (
          <div className="flex items-center gap-2 pr-2 border-r border-slate-200 dark:border-white/10">
            <Globe className="h-4 w-4 text-sky-500" />
            <span className="text-sm font-semibold whitespace-nowrap">
              Global Connection Map
            </span>
          </div>
        )}

        <div className={`inline-flex items-center rounded-md p-0.5 ${tokens.segmentedBg}`}>
          {(
            [
              { id: 'active', label: 'Active' },
              { id: 'flagged', label: 'Flagged Only' },
              { id: 'all', label: 'Include Blocked' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setFilterMode(item.id)}
              className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                filterMode === item.id
                  ? tokens.segmentedActive
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <label className="sr-only" htmlFor="map-home-select">
          Local host region
        </label>
        <select
          id="map-home-select"
          value={homeId}
          onChange={(e) => setHomeId(e.target.value)}
          className={`rounded-md border px-2 py-1 text-xs focus:border-sky-500 focus:outline-none ${tokens.inputBg}`}
        >
          {HOME_LOCATIONS.map((h) => (
            <option key={h.id} value={h.id}>
              Origin: {h.label}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {vpnStatus?.active && (
          <span
            className="inline-flex items-center gap-1.5 rounded-md border border-violet-500/40 bg-violet-500/12 px-2 py-1 text-[11px] font-semibold text-violet-700 dark:text-violet-300 whitespace-nowrap"
            title={`Active VPN tunnel detected on adapter "${vpnStatus.adapterName}" (${vpnStatus.interfaceIp || 'Active'})`}
          >
            <ShieldCheck className="h-3.5 w-3.5 text-violet-500" />
            VPN: {vpnStatus.provider}
          </span>
        )}

        {isElectronDesktop && (
          <button
            type="button"
            onClick={handleToggleGeoIp}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium whitespace-nowrap transition-colors ${
              geoIpEnabled
                ? 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300'
                : `${tokens.border} text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-white/5`
            }`}
            title={
              geoIpEnabled
                ? 'Cached remote-IP city geolocation is enabled (click to disable external IP lookups)'
                : 'Remote-IP geolocation is disabled (click to enable city-level map pins)'
            }
          >
            <Globe className="h-3 w-3" />
            GeoIP: {geoIpEnabled ? 'On' : 'Off'}
          </button>
        )}

        <button
          type="button"
          onClick={onTogglePause}
          className={`inline-flex items-center gap-1 rounded-md border ${tokens.border} px-2.5 py-1 text-xs font-medium whitespace-nowrap hover:bg-slate-100 dark:hover:bg-white/5`}
        >
          {isPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
          {isPaused ? 'Resume' : 'Pause'}
        </button>

        {isFullScreen && (
          <button
            type="button"
            onClick={() => setFullScreenInspectorOpen((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-md border ${tokens.border} px-2.5 py-1 text-xs font-medium whitespace-nowrap hover:bg-slate-100 dark:hover:bg-white/5`}
            title={fullScreenInspectorOpen ? 'Hide inspector panel' : 'Show inspector panel'}
          >
            {fullScreenInspectorOpen ? (
              <PanelRightClose className="h-3.5 w-3.5" />
            ) : (
              <PanelRightOpen className="h-3.5 w-3.5" />
            )}
            Inspector
          </button>
        )}

        {!isFocusMode && (
          <button
            type="button"
            onClick={handleToggleFullScreen}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
              isFullScreen
                ? 'bg-slate-900 text-white hover:bg-slate-800 dark:bg-sky-600 dark:hover:bg-sky-500'
                : `border ${tokens.border} hover:bg-slate-100 dark:hover:bg-white/5`
            }`}
            title={isFullScreen ? 'Exit full screen (Esc)' : 'Expand map to full screen'}
          >
            {isFullScreen ? (
              <>
                <Minimize2 className="h-3.5 w-3.5" />
                Exit Full Screen
              </>
            ) : (
              <>
                <Maximize2 className="h-3.5 w-3.5" />
                Full Screen
              </>
            )}
          </button>
        )}
      </div>
    </div>
  );

  // Interactive Map Viewport Canvas + Floating Zoom Controls & Tooltips
  const mapCanvasViewport = (
    <div
      ref={containerRef}
      className={`relative flex-1 w-full overflow-hidden select-none ${
        isFullScreen || isFocusMode ? 'h-full min-h-0' : 'min-h-[410px] lg:min-h-[460px]'
      }`}
    >
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={handleDoubleClick}
        onMouseLeave={() => {
          if (!dragStateRef.current.active) {
            setHoveredCountryCode(null);
            setHoveredLandName(null);
            setTooltipPos(null);
          }
        }}
        className={`block h-full w-full touch-none ${
          isDragging
            ? 'cursor-grabbing'
            : hoveredCountry
              ? 'cursor-pointer'
              : 'cursor-grab'
        }`}
      />

      {/* Floating Hover Tooltip */}
      {(hoveredCountry || hoveredLandName) && tooltipPos && !isDragging && (
        <div
          className={`pointer-events-none absolute z-20 w-56 rounded-lg border p-2.5 text-xs shadow-lg ${tokens.surface}`}
          style={{
            left: Math.min(
              Math.max(12, tooltipPos.x + 14),
              (containerRef.current?.clientWidth ?? 600) - 240
            ),
            top: Math.max(12, tooltipPos.y - 24),
          }}
        >
          {hoveredCountry ? (
            <>
              <div className="flex items-center justify-between font-semibold">
                <span>
                  {hoveredCountry.city} ({hoveredCountry.countryCode})
                </span>
                {hoveredCountry.flaggedCount > 0 && (
                  <span className="text-[11px] text-red-500">Flagged</span>
                )}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                {hoveredCountry.city} · {hoveredCountry.connections.length} host
                {hoveredCountry.connections.length === 1 ? '' : 's'}
              </div>
              <div className="mt-2 flex items-center justify-between font-mono text-[11px] tabular-nums">
                <span className="text-sky-600 dark:text-sky-400">
                  ↓ {formatSpeed(hoveredCountry.inBps)}
                </span>
                <span className="text-amber-600 dark:text-amber-400">
                  ↑ {formatSpeed(hoveredCountry.outBps)}
                </span>
              </div>
            </>
          ) : (
            <div className="font-medium">{hoveredLandName}</div>
          )}
        </div>
      )}

      {/* Floating Pan/Zoom Controls (Bottom-Right) */}
      <div
        className={`absolute bottom-3 right-3 z-10 flex flex-col items-center rounded-lg border shadow-md overflow-hidden ${tokens.surface}`}
      >
        <button
          type="button"
          onClick={() => zoomAtPoint(1.45)}
          disabled={transform.scale >= MAX_SCALE}
          className="p-2 text-slate-700 hover:bg-slate-100 disabled:opacity-35 dark:text-slate-200 dark:hover:bg-white/10"
          title="Zoom in"
          aria-label="Zoom in"
        >
          <Plus className="h-4 w-4" />
        </button>
        <div
          className={`w-full border-y ${tokens.border} px-1.5 py-1 text-center font-mono text-[10px] tabular-nums text-slate-500 dark:text-slate-400`}
        >
          {Math.round(transform.scale * 100)}%
        </div>
        <button
          type="button"
          onClick={() => zoomAtPoint(1 / 1.45)}
          disabled={transform.scale <= MIN_SCALE}
          className="p-2 text-slate-700 hover:bg-slate-100 disabled:opacity-35 dark:text-slate-200 dark:hover:bg-white/10"
          title="Zoom out"
          aria-label="Zoom out"
        >
          <Minus className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={resetView}
          disabled={transform.scale === 1 && transform.tx === 0 && transform.ty === 0}
          className={`border-t ${tokens.border} p-2 text-slate-700 hover:bg-slate-100 disabled:opacity-35 dark:text-slate-200 dark:hover:bg-white/10`}
          title="Reset map view"
          aria-label="Reset map view"
        >
          <RotateCcw className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Subtle Legend & Controls Hint (Bottom-Left) */}
      <div className="pointer-events-none absolute bottom-3 left-3 flex flex-wrap items-center gap-3.5 rounded-md bg-white/85 px-3 py-1.5 text-[11px] text-slate-600 backdrop-blur-xs dark:bg-slate-950/80 dark:text-slate-300">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-emerald-500" />
          This Host
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-sky-500" />
          Verified
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-violet-500" />
          VPN
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-red-500" />
          Flagged
        </span>
        <span className="text-slate-400 hidden sm:inline">
          Scroll to zoom · Drag to pan · Click marker to inspect
        </span>
      </div>
    </div>
  );

  // Focus Mode: render the interactive Map box directly beneath the Focus header
  if (isFocusMode) {
    return (
      <div className="flex flex-1 min-h-0 h-full flex-col overflow-hidden">
        {mapToolbar}
        {mapCanvasViewport}
      </div>
    );
  }

  // Full Screen Overlay Layout (clears the 32px Electron native titlebar overlay on desktop)
  if (isFullScreen) {
    return (
      <div
        className={`fixed inset-x-0 bottom-0 ${isElectronDesktop ? 'top-8' : 'top-0'} z-50 flex flex-col ${tokens.pageBg}`}
        role="dialog"
        aria-modal="true"
        aria-label="Full screen world connection map"
      >
        <div className={`${tokens.headerBg}`}>{mapToolbar}</div>
        <div className="flex flex-1 min-h-0 overflow-hidden">
          <div className="flex-1 flex flex-col min-w-0">{mapCanvasViewport}</div>
          {fullScreenInspectorOpen && (
            <aside
              className={`w-80 sm:w-96 shrink-0 flex flex-col border-l ${tokens.surface}`}
            >
              {inspectorContent}
            </aside>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Top KPI Telemetry Strip */}
      <div className={`grid grid-cols-2 gap-4 lg:grid-cols-4 border-b ${tokens.border} pb-4`}>
        <div>
          <div className="text-xs text-slate-500 dark:text-slate-400">Connected Countries</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums">
            {connectedCountriesCount}
          </div>
          <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Origin: {homeLocation.city}
          </div>
        </div>

        <div>
          <div className="text-xs text-slate-500 dark:text-slate-400">Active Global Endpoints</div>
          <div className="mt-1 font-mono text-xl font-semibold text-sky-600 tabular-nums dark:text-sky-400">
            {activeEndpointsCount}
          </div>
          <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Across {apps.filter((a) => a.firewallState === 'allowed').length} active apps
          </div>
        </div>

        <div>
          <div className="text-xs text-slate-500 dark:text-slate-400">Flagged Foreign Hosts</div>
          <div
            className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
              flaggedForeignCount > 0
                ? 'text-red-600 dark:text-red-400'
                : 'text-emerald-600 dark:text-emerald-400'
            }`}
          >
            {flaggedForeignCount}
          </div>
          <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            {flaggedForeignCount > 0 ? 'Click red markers to block' : 'No active foreign threats'}
          </div>
        </div>

        <div>
          <div className="text-xs text-slate-500 dark:text-slate-400">Top Foreign Destination</div>
          <div className="mt-1 text-xl font-semibold truncate">
            {topForeignCountry ? topForeignCountry.name : 'None'}
          </div>
          <div className="mt-0.5 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
            {topForeignCountry
              ? formatSpeed(topForeignCountry.inBps + topForeignCountry.outBps)
              : formatSpeed(0)}
          </div>
        </div>
      </div>

      {/* Main Split: Zoomable World Map Canvas + Selected Country Inspector */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12 items-stretch">
        <section
          className={`xl:col-span-8 flex flex-col rounded-xl border ${tokens.surface} overflow-hidden`}
        >
          {mapToolbar}
          {mapCanvasViewport}
        </section>

        <section
          className={`xl:col-span-4 flex flex-col rounded-xl border ${tokens.surface} overflow-hidden`}
        >
          {inspectorContent}
        </section>
      </div>

      {/* Bottom Table: Global Destinations by Country */}
      <section className={`rounded-xl border ${tokens.surface} overflow-hidden`}>
        <div className={`flex items-center justify-between border-b ${tokens.border} px-4 py-3`}>
          <div className="flex items-center gap-2">
            <Globe className="h-4 w-4 text-sky-500" />
            <h2 className="text-sm font-semibold">Global Traffic by Country</h2>
          </div>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            Click any country row to zoom &amp; center on map
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className={`border-b ${tokens.border} text-slate-500 dark:text-slate-400`}>
                <th className="py-2.5 pl-4 pr-3 font-medium">Country &amp; Hub</th>
                <th className="px-3 py-2.5 font-medium">Active Applications</th>
                <th className="px-3 py-2.5 font-medium">Posture</th>
                <th className="px-3 py-2.5 font-medium w-44">Traffic Share</th>
                <th className="px-3 py-2.5 font-medium text-right">Download</th>
                <th className="px-3 py-2.5 font-medium text-right">Upload</th>
                <th className="py-2.5 pl-3 pr-4 font-medium text-right">Total</th>
              </tr>
            </thead>
            <tbody className={`divide-y ${tokens.divider}`}>
              {countryAggregates.map((c) => {
                const isSelected = activeSelectedCountry?.code === c.code;
                const totalSpeed = c.inBps + c.outBps;
                const pct = Math.max(3, Math.round((totalSpeed / maxCountryTotalBps) * 100));
                const uniqueApps = Array.from(new Set(c.connections.map((x) => x.app.name)));

                return (
                  <tr
                    key={c.code}
                    onClick={() => focusCountryOnMap(c)}
                    className={`cursor-pointer transition-colors ${tokens.rowHover} ${
                      isSelected ? 'bg-sky-500/[0.06]' : ''
                    }`}
                  >
                    <td className="py-2.5 pl-4 pr-3 whitespace-nowrap">
                      <span className="font-mono font-semibold text-slate-500 dark:text-slate-400 mr-2">
                        {c.countryCode}
                      </span>
                      <span className="font-medium">{c.name}</span>
                      <span className="ml-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                        · {c.city}
                      </span>
                    </td>

                    <td className="px-3 py-2.5 text-slate-600 dark:text-slate-300 max-w-xs truncate">
                      {uniqueApps.join(', ')}
                    </td>

                    <td className="px-3 py-2.5 whitespace-nowrap">
                      {c.flaggedCount > 0 ? (
                        <span className="inline-flex items-center gap-1 font-medium text-red-600 dark:text-red-400">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          {c.flaggedCount} Flagged
                        </span>
                      ) : c.activeCount === 0 ? (
                        <span className="inline-flex items-center gap-1 text-slate-500">
                          <ShieldBan className="h-3.5 w-3.5" />
                          Blocked
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                          <ShieldCheck className="h-3.5 w-3.5" />
                          Verified
                        </span>
                      )}
                    </td>

                    <td className="px-3 py-2.5">
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-white/10">
                        <div
                          className={`h-full rounded-full ${
                            c.flaggedCount > 0 ? 'bg-red-500' : 'bg-sky-500'
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </td>

                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-sky-600 dark:text-sky-400 whitespace-nowrap">
                      {formatSpeed(c.inBps)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-amber-600 dark:text-amber-400 whitespace-nowrap">
                      {formatSpeed(c.outBps)}
                    </td>
                    <td className="py-2.5 pl-3 pr-4 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {formatBytes(c.totalBytes)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
