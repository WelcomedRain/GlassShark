export interface ScannedPort {
  port: number;
  protocol: 'TCP' | 'UDP';
  service: string;
  banner: string;
  risk: 'normal' | 'caution' | 'exposed';
}

export interface ScannedHost {
  id: string;
  ip: string;
  hostname: string;
  mac: string;
  vendor: string;
  osFingerprint: string;
  rttMs: number;
  exposureLevel: 'nominal' | 'review' | 'exposed';
  ports: ScannedPort[];
  lastScanned: number;
}

const now = Date.now();

export const INITIAL_SCAN_RESULTS: ScannedHost[] = [
  {
    id: 'scan-1',
    ip: '192.168.1.1',
    hostname: 'udm-pro.lan',
    mac: '74:AC:B9:40:12:8E',
    vendor: 'Ubiquiti Networks',
    osFingerprint: 'UniFi OS (Linux 5.15)',
    rttMs: 1.1,
    exposureLevel: 'nominal',
    lastScanned: now - 120_000,
    ports: [
      { port: 53, protocol: 'UDP', service: 'DNS', banner: 'dnsmasq 2.89', risk: 'normal' },
      { port: 80, protocol: 'TCP', service: 'HTTP', banner: 'nginx redirect -> 443', risk: 'normal' },
      { port: 443, protocol: 'TCP', service: 'HTTPS', banner: 'UniFi Network Console TLS 1.3', risk: 'normal' },
    ],
  },
  {
    id: 'scan-2',
    ip: '192.168.1.20',
    hostname: 'synology-nas.lan',
    mac: '00:11:32:E4:7B:19',
    vendor: 'Synology Incorporated',
    osFingerprint: 'Synology DSM 7.2 (Linux)',
    rttMs: 1.8,
    exposureLevel: 'review',
    lastScanned: now - 120_000,
    ports: [
      { port: 22, protocol: 'TCP', service: 'SSH', banner: 'OpenSSH 8.2p1', risk: 'caution' },
      { port: 445, protocol: 'TCP', service: 'SMB', banner: 'Samba 4.15.13 File Sharing', risk: 'caution' },
      { port: 5001, protocol: 'TCP', service: 'DSM HTTPS', banner: 'Synology Web Portal TLS 1.3', risk: 'normal' },
    ],
  },
  {
    id: 'scan-3',
    ip: '192.168.1.104',
    hostname: 'workstation-alpha.lan',
    mac: 'D8:BB:C1:8F:22:0A',
    vendor: 'Intel Corporate',
    osFingerprint: 'Windows 11 Pro 24H2',
    rttMs: 0.2,
    exposureLevel: 'nominal',
    lastScanned: now - 120_000,
    ports: [
      { port: 3000, protocol: 'TCP', service: 'Dev HTTP', banner: 'Node.js / Vite Local Server', risk: 'normal' },
      { port: 5353, protocol: 'UDP', service: 'mDNS', banner: 'Multicast DNS Responder', risk: 'normal' },
    ],
  },
  {
    id: 'scan-4',
    ip: '192.168.1.118',
    hostname: 'macbook-pro-16.lan',
    mac: 'A4:83:E7:29:5C:41',
    vendor: 'Apple, Inc.',
    osFingerprint: 'macOS 15 Sequoia',
    rttMs: 3.9,
    exposureLevel: 'nominal',
    lastScanned: now - 120_000,
    ports: [
      { port: 5000, protocol: 'TCP', service: 'AirPlay', banner: 'AirTunes Receiver', risk: 'normal' },
      { port: 7000, protocol: 'TCP', service: 'AirPlay', banner: 'Control Channel', risk: 'normal' },
    ],
  },
  {
    id: 'scan-5',
    ip: '192.168.1.147',
    hostname: 'esp32-node-9144.lan',
    mac: 'B4:E6:2D:91:44:0C',
    vendor: 'Espressif Inc.',
    osFingerprint: 'Embedded FreeRTOS / lwIP',
    rttMs: 17.4,
    exposureLevel: 'exposed',
    lastScanned: now - 120_000,
    ports: [
      { port: 23, protocol: 'TCP', service: 'Telnet', banner: 'Unencrypted BusyBox Telnet Shell', risk: 'exposed' },
      { port: 80, protocol: 'TCP', service: 'HTTP', banner: 'ESP-IDF Web Config (No TLS)', risk: 'caution' },
      { port: 8080, protocol: 'TCP', service: 'HTTP-Alt', banner: 'Debug Telemetry Endpoint', risk: 'exposed' },
    ],
  },
];

export const DISCOVERABLE_SCAN_HOST: ScannedHost = {
  id: 'scan-6',
  ip: '192.168.1.163',
  hostname: 'ipcam-7d22.lan',
  mac: '3C:61:05:7D:22:9F',
  vendor: 'Shenzhen Bilian Electronic',
  osFingerprint: 'Embedded Linux 3.10 (BusyBox)',
  rttMs: 22.8,
  exposureLevel: 'exposed',
  lastScanned: now,
  ports: [
    { port: 23, protocol: 'TCP', service: 'Telnet', banner: 'Default root login prompt detected', risk: 'exposed' },
    { port: 554, protocol: 'TCP', service: 'RTSP', banner: 'H.264 Live Video Stream (Unauthenticated)', risk: 'exposed' },
    { port: 8000, protocol: 'TCP', service: 'HTTP-Mgmt', banner: 'IPC Web Admin v2.1', risk: 'caution' },
  ],
};
