import React from 'react';

interface IconProps {
  className?: string;
}

/**
 * Crisp 24x24 Lucide-style LAN (Computer + Ethernet Cable) icon with a diagonal slash
 * for the "Pause Internet" control.
 */
export const LanOffIcon: React.FC<IconProps> = ({ className = 'h-3.5 w-3.5' }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    {/* Computer monitor */}
    <path d="M9 4h5a2 2 0 0 1 2 2v5" />
    <path d="M13 15H4a2 2 0 0 1-2-2V6a2 2 0 0 1 .4-1.2" />
    <path d="M9 15v4" />
    <path d="M6 19h6" />
    {/* Ethernet cable & RJ-45 plug */}
    <rect x="18" y="6" width="4" height="5" rx="1" />
    <path d="M20 11v4" />
    {/* Diagonal pause/off slash */}
    <path d="M2 2l20 20" />
  </svg>
);

/**
 * Matching intact LAN (Computer + Ethernet Cable) icon for the "Resume Internet" control.
 */
export const LanOnIcon: React.FC<IconProps> = ({ className = 'h-3.5 w-3.5' }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    {/* Computer monitor */}
    <rect x="2" y="4" width="13" height="11" rx="2" />
    <path d="M8.5 15v4" />
    <path d="M5.5 19h6" />
    {/* Ethernet cable & RJ-45 plug */}
    <rect x="18" y="6" width="4" height="5" rx="1" />
    <path d="M20 11v6a2 2 0 0 1-2 2h-3.5" />
  </svg>
);
