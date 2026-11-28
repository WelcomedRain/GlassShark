import { useEffect } from 'react';

const BASE_TITLE = 'GlassShark — Network Monitor & Firewall';

function drawBadgeFavicon(count: number, isSnoozed = false): string {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  // Rounded dark shield/app base icon
  ctx.fillStyle = '#0F172A';
  ctx.beginPath();
  ctx.roundRect(2, 2, 60, 60, 14);
  ctx.fill();

  ctx.strokeStyle = isSnoozed ? '#F59E0B' : count > 0 ? '#EF4444' : '#38BDF8';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(3.5, 3.5, 57, 57, 13);
  ctx.stroke();

  // Crisp GlassShark waveform glyph
  ctx.strokeStyle = isSnoozed ? '#F59E0B' : '#38BDF8';
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(13, 38);
  ctx.lineTo(22, 38);
  ctx.lineTo(28, 22);
  ctx.lineTo(36, 44);
  ctx.lineTo(42, 30);
  ctx.lineTo(51, 30);
  ctx.stroke();

  // Unread alert badge in top-right corner (suppressed while snoozed)
  if (!isSnoozed && count > 0) {
    const label = count > 99 ? '99+' : String(count);
    const badgeRadius = label.length > 2 ? 17 : 15;
    const cx = 47;
    const cy = 17;

    ctx.fillStyle = '#DC2626';
    ctx.beginPath();
    ctx.arc(cx, cy, badgeRadius, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${label.length > 2 ? 14 : 18}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, cx, cy + 1);
  }

  return canvas.toDataURL('image/png');
}

function setFaviconHref(dataUrl: string) {
  if (!dataUrl) return;
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    link.type = 'image/png';
    document.head.appendChild(link);
  }
  link.href = dataUrl;
}

export function useTaskbarAlertBadge(unreadCount: number, isSnoozed = false) {
  useEffect(() => {
    // 1. Update browser tab / taskbar window title
    if (isSnoozed) {
      document.title = `[Snoozed] ${BASE_TITLE}`;
    } else {
      document.title = unreadCount > 0 ? `(${unreadCount}) ${BASE_TITLE}` : BASE_TITLE;
    }

    // 2. Update dynamic favicon icon with live alert count badge
    try {
      const iconUrl = drawBadgeFavicon(unreadCount, isSnoozed);
      setFaviconHref(iconUrl);
    } catch {
      // Canvas unavailable
    }

    // 3. Update OS taskbar / Dock icon badge via Web App Badging API (Chrome/Edge PWA)
    const nav = navigator as Navigator & {
      setAppBadge?: (contents?: number) => Promise<void>;
      clearAppBadge?: () => Promise<void>;
    };

    const effectiveCount = isSnoozed ? 0 : unreadCount;
    if (effectiveCount > 0 && typeof nav.setAppBadge === 'function') {
      nav.setAppBadge(effectiveCount).catch(() => {});
    } else if (effectiveCount === 0 && typeof nav.clearAppBadge === 'function') {
      nav.clearAppBadge().catch(() => {});
    }
  }, [unreadCount, isSnoozed]);
}
