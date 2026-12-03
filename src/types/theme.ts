export type DesignThemeId = 'obsidian' | 'arctic' | 'midnight';

export type DesignLayoutId = 'horizon' | 'rail' | 'instrument';

export type ViewDensityMode = 'expanded' | 'focus' | 'dashboard' | 'compact';

export interface DesignLayoutMeta {
  id: DesignLayoutId;
  name: string;
  subtitle: string;
  description: string;
}

export const DESIGN_LAYOUTS: DesignLayoutMeta[] = [
  {
    id: 'horizon',
    name: 'Horizon Glass',
    subtitle: 'Top Navigation · Framed Cards',
    description:
      'Classic GlassWire desktop composition with a single-row top tab bar, full-width traffic canvas, and crisp framed data surfaces.',
  },
  {
    id: 'rail',
    name: 'Command Rail',
    subtitle: 'Left Sidebar · Cockpit Split',
    description:
      'Dedicated vertical navigation rail paired with a high-density operational cockpit that docks Remote Hosts beside the live graph.',
  },
  {
    id: 'instrument',
    name: 'Instrument Deck',
    subtitle: 'Top-Center Deck · Open Hairlines',
    description:
      'Editorial precision-instrument layout with a pill navigation deck centered in the top header, borderless hairline dividers, and oversized tabular metrics.',
  },
];

export interface DesignThemeMeta {
  id: DesignThemeId;
  name: string;
  tagline: string;
  description: string;
  isDark: boolean;
  preview: {
    canvas: string;
    surface: string;
    border: string;
    text: string;
    muted: string;
    series: [string, string, string, string];
  };
}

export const DESIGN_THEMES: DesignThemeMeta[] = [
  {
    id: 'obsidian',
    name: 'Obsidian Glass',
    tagline: 'Deep Dark Frosted',
    description:
      'Deep obsidian backdrop with subtle frosted glass surfaces, fine luminous hairlines, and vivid stacked application ribbons.',
    isDark: true,
    preview: {
      canvas: '#070A10',
      surface: '#0F1522',
      border: 'rgba(148, 163, 184, 0.16)',
      text: '#F1F5F9',
      muted: '#94A3B8',
      series: ['#22D3EE', '#A78BFA', '#34D399', '#F59E0B'],
    },
  },
  {
    id: 'arctic',
    name: 'Arctic Glass',
    tagline: 'Airy Light Glass',
    description:
      'Airy frosted white panels over a crisp cool-alabaster canvas with delicate slate borders and high-contrast crimson block controls.',
    isDark: false,
    preview: {
      canvas: '#F2F5FA',
      surface: '#FFFFFF',
      border: 'rgba(15, 23, 42, 0.1)',
      text: '#0F172A',
      muted: '#64748B',
      series: ['#0284C7', '#7C3AED', '#059669', '#D97706'],
    },
  },
  {
    id: 'midnight',
    name: 'Midnight Studio',
    tagline: 'Low-Glare Graphite',
    description:
      'Refined low-glare graphite surfaces with restrained architectural contrast, softer jewel-tone traffic waves, and maximum legibility.',
    isDark: true,
    preview: {
      canvas: '#0D0F12',
      surface: '#15181E',
      border: 'rgba(255, 255, 255, 0.08)',
      text: '#ECEEF2',
      muted: '#8B92A0',
      series: ['#60A5FA', '#C084FC', '#2DD4BF', '#EAB308'],
    },
  },
];

export interface ThemeTokens {
  isDark: boolean;
  pageBg: string;
  headerBg: string;
  railBg: string;
  dockBg: string;
  surface: string;
  surfaceSubtle: string;
  border: string;
  divider: string;
  inputBg: string;
  segmentedBg: string;
  segmentedActive: string;
  rowHover: string;
  graphColors: {
    grid: string;
    label: string;
    inbound: string;
    inboundTop: string;
    inboundBottom: string;
    outbound: string;
    outboundTop: string;
    outboundBottom: string;
    ghost: string;
    crosshair: string;
    nodeRing: string;
    appPalette: string[];
  };
}

export function getThemeTokens(id: DesignThemeId): ThemeTokens {
  if (id === 'arctic') {
    return {
      isDark: false,
      pageBg: 'bg-[#F2F5FA] text-slate-900',
      headerBg: 'bg-white/85 backdrop-blur-md border-slate-200/90',
      railBg: 'bg-white/95 border-slate-200/90',
      dockBg: 'bg-white/92 backdrop-blur-xl border-slate-200 shadow-lg',
      surface: 'bg-white/95 backdrop-blur-sm border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.04)]',
      surfaceSubtle: 'bg-slate-50/90 border-slate-200/80',
      border: 'border-slate-200/90',
      divider: 'divide-slate-200/80',
      inputBg: 'bg-slate-50 border-slate-200 text-slate-900 placeholder:text-slate-400',
      segmentedBg: 'bg-slate-100/90',
      segmentedActive: 'bg-white text-slate-900 shadow-xs',
      rowHover: 'hover:bg-slate-50/90',
      graphColors: {
        grid: 'rgba(15, 23, 42, 0.07)',
        label: '#64748B',
        inbound: '#0284C7',
        inboundTop: 'rgba(2, 132, 199, 0.22)',
        inboundBottom: 'rgba(2, 132, 199, 0.01)',
        outbound: '#D97706',
        outboundTop: 'rgba(217, 119, 6, 0.2)',
        outboundBottom: 'rgba(217, 119, 6, 0.01)',
        ghost: 'rgba(100, 116, 139, 0.25)',
        crosshair: 'rgba(15, 23, 42, 0.35)',
        nodeRing: '#FFFFFF',
        appPalette: ['#0284C7', '#7C3AED', '#059669', '#0891B2', '#4F46E5', '#D97706'],
      },
    };
  }

  if (id === 'midnight') {
    return {
      isDark: true,
      pageBg: 'bg-[#0D0F12] text-[#ECEEF2]',
      headerBg: 'bg-[#0D0F12]/90 backdrop-blur-md border-white/[0.08]',
      railBg: 'bg-[#11141A] border-white/[0.08]',
      dockBg: 'bg-[#171B22]/92 backdrop-blur-xl border-white/[0.12] shadow-2xl',
      surface: 'bg-[#15181E] border-white/[0.08]',
      surfaceSubtle: 'bg-[#111419] border-white/[0.07]',
      border: 'border-white/[0.08]',
      divider: 'divide-white/[0.07]',
      inputBg: 'bg-[#0F1216] border-white/[0.1] text-slate-100 placeholder:text-slate-500',
      segmentedBg: 'bg-[#0F1216]',
      segmentedActive: 'bg-[#212630] text-slate-100',
      rowHover: 'hover:bg-white/[0.03]',
      graphColors: {
        grid: 'rgba(255, 255, 255, 0.06)',
        label: '#8B92A0',
        inbound: '#60A5FA',
        inboundTop: 'rgba(96, 165, 250, 0.24)',
        inboundBottom: 'rgba(96, 165, 250, 0.01)',
        outbound: '#EAB308',
        outboundTop: 'rgba(234, 179, 8, 0.2)',
        outboundBottom: 'rgba(234, 179, 8, 0.01)',
        ghost: 'rgba(148, 163, 184, 0.22)',
        crosshair: 'rgba(236, 238, 242, 0.35)',
        nodeRing: '#15181E',
        appPalette: ['#60A5FA', '#C084FC', '#2DD4BF', '#818CF8', '#34D399', '#FBBF24'],
      },
    };
  }

  return {
    isDark: true,
    pageBg:
      'bg-[#070A10] text-slate-100 bg-[radial-gradient(ellipse_at_top,_rgba(56,189,248,0.06),_transparent_55%)]',
    headerBg: 'bg-[#090D16]/80 backdrop-blur-xl border-white/[0.08]',
    railBg: 'bg-[#090D16]/90 backdrop-blur-xl border-white/[0.08]',
    dockBg: 'bg-[#0E1422]/90 backdrop-blur-xl border-white/[0.12] shadow-2xl',
    surface:
      'bg-[#0E1422]/85 backdrop-blur-md border-white/[0.08] shadow-[0_1px_0_rgba(255,255,255,0.03)_inset]',
    surfaceSubtle: 'bg-[#0A0F1A]/80 border-white/[0.07]',
    border: 'border-white/[0.08]',
    divider: 'divide-white/[0.07]',
    inputBg: 'bg-[#0A0F1A] border-white/[0.1] text-slate-100 placeholder:text-slate-500',
    segmentedBg: 'bg-[#090D16] border border-white/[0.06]',
    segmentedActive: 'bg-[#172136] text-slate-50 shadow-xs',
    rowHover: 'hover:bg-white/[0.03]',
    graphColors: {
      grid: 'rgba(148, 163, 184, 0.09)',
      label: '#8FA0B8',
      inbound: '#22D3EE',
      inboundTop: 'rgba(34, 211, 238, 0.28)',
      inboundBottom: 'rgba(34, 211, 238, 0.01)',
      outbound: '#F59E0B',
      outboundTop: 'rgba(245, 158, 11, 0.24)',
      outboundBottom: 'rgba(245, 158, 11, 0.01)',
      ghost: 'rgba(148, 163, 184, 0.22)',
      crosshair: 'rgba(226, 232, 240, 0.42)',
      nodeRing: '#0E1422',
      appPalette: ['#22D3EE', '#A78BFA', '#34D399', '#38BDF8', '#F472B6', '#FBBF24'],
    },
  };
}
