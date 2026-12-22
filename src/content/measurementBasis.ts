import type { ActiveTab } from '../types/network';

/**
 * What every page actually measures — the single source of truth.
 *
 * This is deliberately typed as `Record<ActiveTab, PageBasis>`. Adding a page
 * to `ActiveTab` without describing it here is a compile error, not an
 * oversight someone notices months later. That is the whole point: the
 * in-app legends, the Help panel and anything else that explains GlassShark's
 * numbers all read from this object, so there is only one place to be wrong
 * and the build refuses to let it go missing.
 *
 * When you change how a figure is produced, change it here in the same commit.
 * The copy below is user-facing.
 */
export interface PageBasis {
  /** The heading this sits under, as the app shows it. */
  title: string;
  /** One line under the page heading. Keep it to a sentence. */
  legend: string;
  /** What the figures on this page are. */
  measures: string;
  /** Where Windows hands them over. */
  source: string;
  /** How often it is sampled, or what period it covers. */
  cadence: string;
  /** What this page cannot tell you. Omit only if there is genuinely nothing. */
  limits?: string;
}

export const MEASUREMENT_BASIS: Record<ActiveTab, PageBasis> = {
  graph: {
    title: 'Real-Time Graph',
    legend:
      'Machine totals measured from the Windows adapter counters · per-app bytes measured from Event Tracing for Windows when running as Administrator, otherwise estimated',
    measures:
      'Inbound and outbound throughput for the whole machine, and how that divides between applications.',
    source:
      'Machine totals come from the network adapter’s own byte counters. Per-app figures come from the Microsoft-Windows-Kernel-Network ETW provider, which reports the bytes each process sent and received. Without Administrator there is no ETW session, and GlassShark falls back to apportioning the machine total by each process’s share of open sockets, which it labels as an estimate.',
    cadence: 'Sampled about every 2.5 seconds, drawn over the range you select.',
    limits:
      'Traffic to 127.0.0.1 is excluded. The provider reports local traffic to both ends of the conversation, which would double-count it, and the adapter counters never see it at all.',
  },
  map: {
    title: 'World Connection Map',
    legend: 'Countries resolved from the remote IP address, cached locally for 7 days',
    measures: 'Where the remote end of each active connection is, by country.',
    source:
      'The remote address of each connection is looked up against a public IP geolocation service. Results are cached on disk and the lookup can be switched off entirely.',
    cadence: 'Follows the live connection list; each address is looked up once per 7 days.',
    limits:
      'Geolocation of an IP address is approximate and names where the address is registered, which for a VPN or a CDN is not where the other person is.',
  },
  scanner: {
    title: 'Connected Devices & LAN Scanner',
    legend: 'Devices seen on your local network, from the ARP neighbour table and an active sweep',
    measures: 'Which devices are present on your local network, and how they are reached.',
    source:
      'The Windows neighbour (ARP) table, plus an active sweep of the local subnet. Where an eero account is connected, its device list is merged in.',
    cadence: 'Refreshed on demand and on a slow background cycle.',
    limits:
      'A device that is powered down, asleep, or on a different subnet will not appear. Manufacturer names are inferred from the MAC address prefix.',
  },
  performance: {
    title: 'Performance Diagnostic',
    legend: 'This machine\u2019s own recorded history, plus an active speed test you start',
    measures:
      'CPU, memory, GPU, disk, network and temperature as they were recorded over time, and on demand, achievable download and upload throughput.',
    source:
      'The same Windows counters the Hardware page reads, sampled every 2.5 seconds and kept as one point per 10 seconds for 7 days and one point a minute for 60 days. Disk busy is the share of time the busiest single drive was not idle, because Windows\u2019 own total averages every drive together and hides one that is flat out. The network and disk charts open on this PC\u2019s ordinary range, the level the line stays under 95% of the time plus headroom, and anything higher runs off the top with its peak noted. Lines are averages, except that each line\u2019s peak and anything past the ordinary range are drawn at the highest reading. Speed tests are marked and count toward the averages and peaks, but not toward what is ordinary. Speed figures come from data transferred against a public test endpoint and timed.',
    cadence:
      'Recorded while GlassShark is running, whichever page is open, and paused while it is snoozed. The speed test runs only when you start it.',
    limits:
      'History exists only for time GlassShark was watching: hours when it was closed or snoozed, or the PC was asleep, are gaps, not flat lines, and are drawn as gaps. A reading the machine does not report \u2014 GPU figures with no NVIDIA card, temperatures without LibreHardwareMonitor \u2014 is stored as absent rather than as zero. Nothing here says what made the machine feel slow; it shows what was happening and what was unusual for this machine, and leaves the conclusion to you.',
  },
  inspect: {
    title: 'Live Stream & DNS Inspector',
    legend: 'Connections and name lookups as they happen, from the Windows socket table',
    measures: 'Individual connections, their remote endpoints and ports, and DNS activity.',
    source: 'The Windows TCP and UDP connection tables, and DNS resolution events.',
    cadence: 'Refreshed with the main poll, about every 2.5 seconds.',
    limits:
      'This is connection metadata, not packet capture. GlassShark never reads the contents of your traffic.',
  },
  firewall: {
    title: 'Host Firewall',
    legend: 'Rules GlassShark created in Windows Defender Firewall · blocking requires Administrator',
    measures: 'Which applications are permitted or blocked, and the rules GlassShark manages.',
    source:
      'Windows Defender Firewall. GlassShark creates rules under its own name prefix and only ever reads back and removes its own, so rules you made elsewhere are left untouched.',
    cadence: 'Read with the main poll; written the moment you act.',
    limits:
      'Creating or removing a rule requires Administrator. Without it GlassShark still monitors, but cannot block.',
  },
  usage: {
    title: 'Bandwidth Usage',
    legend:
      'Totals accumulated from the same measurements as the Graph, over the retained history window',
    measures: 'How much each application, host, country and category has transferred.',
    source:
      'The same per-app byte accounting the Graph uses, accumulated into stored history. Rows written by older versions are kept and still marked as estimates.',
    cadence: 'Accumulated continuously; history is retained for 24 hours at tiered resolution.',
    limits:
      'Every percentage is a share of what this page is showing, not of all traffic ever. Bytes belonging to a process that has already exited are grouped separately rather than charged to a surviving application.',
  },
  hardware: {
    title: 'Hardware Resources',
    legend:
      'CPU, memory and disk from Windows performance counters · GPU needs an NVIDIA driver · temperatures need LibreHardwareMonitor',
    measures: 'Processor, memory, disk, GPU and temperature readings for this machine.',
    source:
      'CPU, memory and disk come from Windows performance counters. GPU load, temperature, power, clocks and VRAM come from nvidia-smi where an NVIDIA driver is installed. CPU, chipset, VRM and drive temperatures come from LibreHardwareMonitor, read over loopback, if you run it.',
    cadence: 'Polled about every 2.5 seconds.',
    limits:
      'Windows exposes no CPU temperature an unprivileged program can read, so without LibreHardwareMonitor those rows are absent rather than guessed. On hardware without an NVIDIA driver the GPU section is hidden. Where a motherboard has no tachometer signal — fans wired to a separate controller, for example — fan speeds read as zero and cannot be recovered.',
  },
  alerts: {
    title: 'Security Alerts',
    legend: 'Derived from the measurements on the other pages, not from a threat feed',
    measures: 'Notable events: first network activity for an application, unusual patterns, blocks.',
    source:
      'GlassShark’s own rules applied to what the other pages measure — signature status, destination, port, and the balance between bytes sent and received.',
    cadence: 'Evaluated on each poll.',
    limits:
      'These are heuristics, not verdicts, and GlassShark consults no external reputation service unless you enable the optional AI analyst with your own key. An alert means something is worth your attention, not that it is malicious.',
  },
};

/** Every page, in nav order, for rendering the Help table. */
export const MEASUREMENT_BASIS_ORDER: ActiveTab[] = [
  'graph',
  'map',
  'scanner',
  'performance',
  'inspect',
  'firewall',
  'usage',
  'hardware',
  'alerts',
];

/**
 * How GlassShark measures anything, as distinct from what each page shows.
 * Rendered above the per-page table in Help.
 */
export const MEASUREMENT_PRINCIPLES: { heading: string; body: string }[] = [
  {
    heading: 'No kernel driver',
    body: 'GlassShark installs no driver and injects nothing into other processes. Per-app byte accounting uses Event Tracing for Windows through a small bundled helper, glassshark-etw.exe, which subscribes to a provider Windows already publishes. It writes no capture file and exits when GlassShark does.',
  },
  {
    heading: 'Administrator changes what can be measured, not what is shown',
    body: 'Creating an ETW session requires Administrator, and so does writing a firewall rule. Running as a standard user, GlassShark keeps monitoring and says on the page that per-app figures are estimates. It does not quietly present an estimate as a measurement.',
  },
  {
    heading: 'Loopback is excluded',
    body: 'Traffic to 127.0.0.1 never leaves the machine. The ETW provider reports it to both ends of the conversation, so counting it would inflate any application talking to a service on the same PC, and the adapter counters never see it. GlassShark drops it from wire-byte totals.',
  },
  {
    heading: 'Nothing is shown that cannot be measured',
    body: 'Where Windows exposes no figure, GlassShark shows nothing rather than a plausible-looking number. That is why CPU temperature is absent without LibreHardwareMonitor, and why the GPU section is hidden on hardware with no NVIDIA driver.',
  },
  {
    heading: 'Your data stays here',
    body: 'There is no analytics backend. The only outbound lookups are IP geolocation for the World Map, which is cached locally and can be switched off, and the optional AI analyst, which runs only if you supply your own key.',
  },
];
