# Changelog

All notable changes to GlassShark are recorded here.

The release workflow reads this file: when a release is published, the section
matching that version becomes the GitHub release notes, which GlassShark also
shows in its own **Updates** panel. Add a new `## [x.y.z] - YYYY-MM-DD` section
at the top before bumping the version in `package.json`.

## [1.0.55] - 2026-12-24

### Performance page

- **Larger dials in the Load section.** The current reading is now clearly the
  biggest figure, and the dial also marks the average and the peak, so you can
  see at a glance that a drive at 6% now had reached 79%.
- **Softer cards.** Each one has a light tint of its own colour around a white
  dial, which sets the Load section apart from the rest of the page.
- **The refresh countdown is slimmer and grey**, so it no longer looks like part
  of the CPU card.
- **The Load chart can top out at 90%**, where before it jumped from 75 to 100.

### Fixed

- **Average and peak figures were cut off in a narrower window**, so a 43% peak
  could show as "4". They now move onto separate lines when space is short.

## [1.0.54] - 2026-12-23

### Performance page

- **Radial arc gauges inside the four Load cards.** Replaced the plain numeric tiles with split two-tone cards pairing stacked **Avg** / **Peak** stats on the left with a 270° radial arc and centered live/hovered `%` readout on the right.
- **Measured-threshold Notable peaks strip.** Automatically highlights real saturation peaks (`Disk Load ≥ 90%`, `Memory ≥ 90%`, `CPU ≥ 92%`, `GPU ≥ 95%`, `CPU Temp ≥ 90°C`, `GPU Temp ≥ 88°C`) in the visible window; clicking any pill pins the timeline to that moment and explains the physical consequence in plain English (or confirms all vitals stayed within normal headroom).
- **Fixed crosshair pinning & 30-second refresh.** Pinning now stays locked to the exact timestamp across 30-second auto-refreshes and while moving the pointer, with a high-visibility light-yellow **Pinned** status pill and matching **Unpin** pill button.
- **Clearer labels and instructions.** Moved the interaction cue (`Hover to inspect · Click to pin · Drag to zoom`) into the top headroom bar in light blue, clarified the Load chart subtitle, and simplified the bottom chart key.

### Speed test

- **Clarified comparison labels.** Renamed **Last test** to **Latest test** and added a **Multi-Stream** label beside the `↓ / ↑` results on both the **Latest test** and **Previous** rows.

## [1.0.53] - 2026-12-23

### Performance page

- **Moved the 30-second countdown gauge beside the CPU box**, full height of the box with `30s`→`0s` to its left, snapping instantaneously back to full on reset rather than animating upward.
- **Eliminated vertical layout jump** when **Zoom to selection** (renamed from *Zoom into window*) appears or disappears as the pointer moves over the charts.

### Speed test

- **Stacked Last test directly above Previous** in the same comparison row layout so both runs align for instant side-by-side comparison; starting a new test shifts the last run into **Previous** until the new result finishes.

## [1.0.52] - 2026-12-23

### Performance page

- **Replaced the `"now"` label with a 30-second refresh countdown gauge.** The four Load boxes no longer print `"now"` beside each figure (keeping *at pointer* on hover and *pinned* when clicked), and a slim vertical drain gauge in the Recorded History header shows time until the next reading—click it anytime to refresh immediately.
- **Zoom into a dragged window.** Dragging across any graph now offers **Zoom into window** to inspect that exact stretch at full resolution, with a one-click **Back to `<range>`** reset.
- **Click to pin the shared crosshair.** Clicking any point on a graph freezes all four sections on that moment (`unpin` or `Esc` to release).
- **Dark-mode Load boxes.** In Obsidian and Midnight themes, the four Load boxes use a translucent tint of each line's dark colour with light text instead of bright pastel fills.
- **CSV export** for the visible range or dragged selection.

### Speed test

- **Separated the Last Test timestamp from the Multi-Stream pill.** The test date now appears on its own centered line (`Last Test · <date>`) above both meters—pairing cleanly with the **Previous** comparison below—while the pill above the main dial reads simply **Multi-Stream**.

## [1.0.51] - 2026-12-22

### Performance page

- **The large figures show what is happening now**, with the average and peak
  beside each other underneath. The smaller legends follow the same order.
  Point at a graph and they show that moment, as before.
- Every line ends at the latest reading, so the tip of the line and the large
  figure agree.

### Updates

- **The update panel says when a newer version is on its way.** Code reaches
  GitHub a few minutes before its installer, and checking in between only said
  you were up to date. It also shows the time of each check.

## [1.0.50] - 2026-12-22

### Performance page

- **"Disk" named two different things, so each has its own name now.** **Disk
  Load**, in the Load section, is how busy your hardest-working drive was.
  **Disk Transfer**, the section below, is how much data moved.
- Read has its own colour, where before it shared Disk Load's.
- **Figures say what they are.** The large number in each box is marked
  *average*, or *at pointer* while you point at a graph, with the peak written
  out beneath it. The other legends read "avg 1.8, peak 946".

### Fixed

- **The update panel checks for a new version every time it opens.** It used to
  show its previous answer, so it could say you were up to date just after a
  release, until you pressed the button.

## [1.0.49] - 2026-12-22

### Performance page

- **Each graph now has its own section**, holding its title, legend, controls
  and time scale. The CPU, memory, GPU and disk boxes sit inside the Load
  section, in line with its title, where before they looked like a legend for
  the whole page.
- **Graphs stand out from their surroundings**: white on a tinted section with
  a darker outline, and darker axis labels. The speed test's stability curve
  matches.
- Figures follow the pointer only while it is over a graph, so a legend no
  longer changes as you reach for it.

## [1.0.48] - 2026-12-22

### Performance page

- **Spikes are drawn at the height they really reached.** A line is an average,
  so over 6 hours a speed test that hit 946 Mbps drew as 307, on a chart scaled
  for a figure nothing on it showed. Lines, scales, notes and peak figures now
  agree.
- **The pale shading behind the lines is gone.** It marked the lowest and
  highest readings behind each average, and mostly looked like something
  unexplained.
- **The Load chart fits its height to what happened**, topping out at 25, 50,
  75 or 100%. Temperature does the same.
- **Network and disk are taller**, using the room that frees up.
- **The CPU, memory, GPU and disk boxes are pastel with black text**, since
  white was too faint on two of them.
- Hiding a line refits the chart to the ones still showing.

## [1.0.47] - 2026-12-22

### Performance page

- **Network and disk now open on your PC's normal range**, worked out from the
  period you are looking at. Something far bigger, such as a nightly backup or
  a speed test, runs off the top of the chart and back, with a note of how high
  it went.
- **Zoom each chart on its own.** The - and + buttons step out and in, **Show
  full range** fits everything, and clicking a note does the same.
- This replaces the tenfold scale from 1.0.46, so evenly spaced lines are even
  amounts again.
- **Speed tests are back in the network chart**, its averages and its peaks.
  They are still marked, and do not count toward what is normal.

## [1.0.46] - 2026-12-22

### Performance page

- **The CPU, memory, GPU and disk boxes are filled with their line's colour**,
  so the chart can be read at a glance. Click one to hide its line; the box
  turns to an outline.
- **"Busiest disk" is now just "Disk"**, with the chart saying what it means:
  whichever of your drives was working hardest.
- **Speed tests no longer flatten the network chart.** Their traffic is left
  out of the lines, averages and peaks, and a grey marker shows when each ran.
  Results saved before this version are recognised too.
- **Network and disk now use a scale where each line is ten times the one
  below.** Any large transfer did what a speed test did, squashing a day of
  ordinary traffic against the floor. Now both are visible at once.

### Speed test

- **The Single-Stream meter is back**, lifting off the main dial into the
  corner when Multi-Stream begins.
- **The last result stays up** until another test replaces it, including after
  visiting other pages. While a new test runs, and afterwards, the one before
  it is shown alongside. Stopping a test returns to the last result.

### Fixed

- **Public IP was always blank**, and so were the internet provider and test
  server, which showed placeholders. Cloudflare had begun refusing the request
  and had changed the shape of its answer. Tests saved earlier never had these
  details, so they appear from the next test on.
- The test server named is now the one the ping was measured against.
  Connections are routed separately and do not all reach the same city.

## [1.0.45] - 2026-12-22

### The Performance page has one large chart, and room to read it

Six thin strips are now one large chart with three smaller ones under it. What
shares the large chart is whatever shares a scale: CPU, memory, GPU and the
busiest disk are all a percentage of a real limit, so a higher line means
closer to full. Network, disk throughput and temperature have no such limit,
so they keep their own charts below, on the same clock.

- **Point anywhere to read everything at that moment.** Every chart answers
  together, with the exact time shown at the top.
- **Drag to measure part of it.** The figures become the average and peak of
  the stretch you marked. Before this, marking one out did nothing further.
- **Click a name to hide its line** when the chart is busier than you want.
- The speed test now stacks beside the history, meter first, instead of taking
  a full row of its own.

### New: how busy the disks are

GlassShark now records how busy the busiest drive was and how many requests
were waiting on it. It is the busiest drive and not Windows' own total,
because that total averages every drive together: with six drives, one running
flat out reads as about 17%. These readings begin with this version, so
history recorded earlier shows none.

### Fixed

- **Peaks in the 24-hour, 7-day and 30-day views were wrong** in 1.0.43 and
  1.0.44. Every minute was shown with the first minute's peak. Only the
  reading was at fault: the correct peaks were recorded all along, so existing
  history is now shown properly and nothing was lost.
- **Temperature was hatched as "not recorded" while showing a reading.** The
  chart took a missing CPU sensor to mean GlassShark had not been running.
- The one-hour view could show hairline gaps in an unbroken recording.
- The page said recording never pauses. It pauses while GlassShark is snoozed,
  and now says so.

Swap use has left the page, since it belongs on neither scale. It is still
recorded, and the Hardware page still shows it.

## [1.0.44] - 2026-12-18

### The Speed page is now Performance, and shows how this machine has behaved

The old Speed page did one thing, on demand, and sat idle the rest of the
time. It is now the page you go to when something feels wrong — which is
where most people were already going.

Above the speed test there is a timeline of what GlassShark recorded: network,
CPU, memory, disk, GPU and temperature, stacked on one shared clock. Stacking
them is the point. A drop in throughput at the same moment the disk pegged
says something that neither lane says alone, and that alignment is usually
where the answer is.

Pick how far back to look — an hour through thirty days — and drag across the
lanes to mark out a window. Up to six hours is drawn from the 10-second
history; longer views come from the per-minute history and show the peak
within each minute as well as the average, so a brief spike is still visible
in a month-long view instead of being averaged into nothing.

Three things the page will not do. It does not tell you what was wrong: it
never measured "slow", and a verdict assembled from whichever numbers happen
to be collectable would be a guess dressed as a measurement. It does not draw
a line across hours when GlassShark was not running — those are hatched, so
"we were not watching" never looks like "it was quiet". And a reading this
machine does not report, such as GPU load with no NVIDIA card, leaves its lane
empty with a note saying why, rather than showing a convincing zero.

The Hardware page is unchanged and stays where it is. It answers what is
happening now; this one answers what happened.

If you have just updated, the lanes will be empty and say so. Recording began
in 1.0.43, and the page fills in from the moment GlassShark is running.

## [1.0.43] - 2026-12-18

### GlassShark starts remembering how this machine has been behaving

Nothing in this release is visible yet. It exists so that the next one has
something to show.

GlassShark has always sampled CPU, memory, disk, GPU and network every 2.5
seconds, whether or not the Hardware page is open, and has always thrown every
sample away as soon as it was drawn. That is the only reason "why did this feel
slow twenty minutes ago?" has been unanswerable — not missing instrumentation,
just missing memory.

It now keeps those samples: one point every 10 seconds for the last 7 days, and
one point a minute, with the peak as well as the average, for the last 60 days.
The peak matters because a one-minute average hides exactly the kind of
15-second spike that makes a machine feel slow.

The two files are created at their full size and never grow — 17 MB in total,
in GlassShark's own data folder — so a long uptime cannot fill a disk and there
is no cleanup to go wrong.

Two things it deliberately does not do. It records nothing it did not measure:
a machine with no NVIDIA card stores its GPU readings as absent rather than as
zero, so an empty figure can never be mistaken for a cold one. And a period
when GlassShark was not running leaves no records at all, so those hours will
be drawn as gaps rather than as a line invented across them.

A diagnostic page that reads this history is being built next. Starting the
recording now means it will open with real history behind it instead of an
empty chart.

## [1.0.42] - 2026-12-17

### Closing the window no longer breaks the pinned taskbar icon

1.0.41 added a choice for what the window's X button does, and left it set to
the old behaviour — hide to the system tray. That was the wrong way round. The
hidden window is exactly what makes a pinned taskbar icon appear to open a
second copy of GlassShark: with no window on the taskbar there is nothing for
the click to reopen, so Windows starts the program again instead, Administrator
prompt and all.

Closing the window now minimizes it to the taskbar by default. The button stays
where it is, clicking it reopens the window immediately, and there is no
prompt. The tray icon works the same as before, and closing still never quits
GlassShark.

Hiding to the tray is still available in **Settings → Desktop Shortcut &
Startup → When you close the window**, and now says plainly what it costs. If
you already chose one of the two in 1.0.41, your choice is kept.

The title bar's minimize button now takes the same path as the X button, so
both reliably leave a taskbar button behind and both remember where the window
was.

## [1.0.41] - 2026-12-17

### Why GlassShark sometimes appeared to open twice

GlassShark asks Windows for Administrator rights every time it starts, which makes a shortcut pointing at the wrong place unusually painful: instead of a quick, invisible relaunch you get a permission prompt and a genuinely different copy of the program. Two changes address that.

- **GlassShark now checks its own shortcuts.** **Desktop Shortcut & Startup** lists every Desktop, Start menu, taskbar-pin and Startup shortcut that launches GlassShark, flags any pointing at a different copy — or at a folder that no longer exists — and offers to retarget them in one click. Shortcuts belonging to other programs are never touched, however they are named. Windows caches the taskbar pin, so a repaired pin takes effect after signing out, and GlassShark says so rather than claiming a fix you cannot yet see.
- **You can now choose what closing the window does.** Hiding to the system tray, which remains the default, removes the taskbar button — so clicking a pinned icon afterwards has no window to reopen and has to launch GlassShark again, prompting for permission each time. The new alternative minimizes to the taskbar instead, keeping the button alive so a click simply reopens the window. GlassShark keeps monitoring either way, and closing still never quits it.
- The **Start with Windows as Administrator** notice about a stale task now has a button to point the task at the copy you are running, instead of asking you to switch it off and on again.

### Saying where the numbers come from

- **Each page now carries a legend** naming its source, in one line under the page heading, with a link to the full notes. The Graph says machine totals come from the adapter counters and per-app bytes from Event Tracing for Windows; the Map says countries are resolved from the remote IP address; Hardware says temperatures need LibreHardwareMonitor.
- **New Settings → How GlassShark measures.** For every page: what it measures, where the figure comes from, how often it is sampled, and — where it matters — what that page *cannot* tell you. Loopback exclusion, the Administrator boundary, and the absence of any kernel driver are each stated once, plainly. The legends and this panel are generated from the same definitions, so the two cannot disagree, and a page added without an entry will not build.

### Remembering why

- **Decision memos.** Write down why you allowed or blocked an application and GlassShark keeps the note with that program, shows it beside the app on the **Firewall** page, and brings it back the next time you open that app's details. Notes are saved the moment you write them, never expire, and are kept only on this machine, in GlassShark's own data folder — nothing is uploaded anywhere.

## [1.0.40] - 2026-12-17

- **Start with Windows as Administrator.** Measured per-app byte accounting needs Administrator, and Windows will not grant that to an ordinary startup entry without prompting at every sign-in. **Desktop Shortcut & Startup** now offers a second option that registers a Task Scheduler entry instead, starting GlassShark elevated with no prompt. It is only changeable while GlassShark is already elevated, it shows you when the registered task points at a different copy of GlassShark than the one you are running, and it says plainly that anything able to overwrite the program file would inherit those privileges. Turning either startup option on clears the other, so GlassShark never launches twice at sign-in.
- **Fixed the updater occasionally leaving two copies of GlassShark running.** After installing an update the helper waited about three seconds, checked once whether GlassShark had restarted, and launched a second copy if it had not yet appeared — which it often had not, having just had the whole application copied over it. It now waits for the restart the same patient way it already waits for the app to close.
- **Fixed the Pause button not pausing the graph.** Pause froze the data but never reached the chart, which kept advancing its own time window over it, so the graph still appeared to scroll — while hovering the mouse over it did pause, which was backwards. Pause now stops the scroll and Resume restarts it.
- **Fixed a squeezed summary in the process inspector.** On medium and low confidence findings, the longer recommendation text crushed the explanation beside it into a column a few characters wide. The recommendation now wraps below the summary.
- Clicking the taskbar or desktop shortcut while GlassShark is already running now restores the window even if it had been fully closed, rather than doing nothing.

## [1.0.39] - 2026-12-17

### Per-app traffic is now measured, not estimated

- **Measured per-process byte accounting.** GlassShark no longer divides machine totals among applications by their open socket count. A bundled helper (`glassshark-etw.exe`, built from `helper/GlassSharkEtw` in this repository) subscribes to Windows' own `Microsoft-Windows-Kernel-Network` provider and reports the bytes each process actually sent and received. **This requires running GlassShark as Administrator**; as a standard user the app says so plainly and falls back to the previous estimate rather than showing figures it cannot stand behind. No kernel driver is installed either way, and the helper writes no capture file.
- Added a **byte accounting breakdown** showing how the machine total divides into measured per-app bytes and the residual that could not be attributed, so the gap is visible instead of hidden.
- **Fixed loopback being counted twice.** The Windows provider reports local `127.0.0.1` traffic to both ends of the conversation, which inflated any app talking to a service on the same machine. Loopback is now excluded from wire-byte totals, which is also what the adapter counters do.
- Bytes belonging to a process that had already exited are collected under **Process Exited (unattributed)** rather than being silently dropped or charged to a surviving app.
- 24-hour history now stores measured per-app bytes. Rows written by earlier versions are still read correctly and remain marked as estimates.
- On the **Usage** page, the Inbound and Outbound columns now reflect what was measured, every percentage is a share of what the page is actually showing, and the measurement notice is reachable and accurate.

### Hardware page: only what can actually be measured

- **Removed eight readings that were not real.** Several figures on the Hardware page were constants or derived from values Windows does not expose. They are gone rather than plausible-looking.
- **GPU load, temperature, power draw, clocks and VRAM** are read from `nvidia-smi` wherever an NVIDIA driver is present, including the correct VRAM total. On other hardware the GPU tab and gauge are hidden rather than shown empty.
- **CPU, chipset, VRM and system-drive temperatures, and CPU package power** appear when [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor) is running with its web server enabled, read over loopback and attributed on the page. Without it those rows are absent: Windows exposes no CPU temperature an unprivileged program can read.
- The Hardware chart now states the period it covers instead of asserting a fixed 60 seconds.

### Graph and app rows

- Clicking anywhere on an application or endpoint row opens that app, instead of only a small target within it.
- Opening the app inspector no longer narrows the view behind it.
- Ribbon colour and slot now follow the application itself rather than its current rank, so an app keeps its colour as positions change.
- The Graph page defaults to **In / Out** on first run, where totals are directly measured.
- Replaced four competing click affordances on each app row with one, and stopped the ghost legend line from claiming a figure it was not showing.

## [1.0.38] - 2026-12-06

- Fixed **Compact** view floating inside a full-size white window: Electron now shrinks the native window to a dedicated, remembered compact bar size (`880×108`, `minHeight: 96`) and renders the traffic bar edge-to-edge with a slim draggable title strip clear of the Windows window controls.

## [1.0.37] - 2026-12-06

- Styled the Graph page's **Inbound** and **Outbound** filter buttons to match their chart ribbon colors (sky blue for Inbound, amber for Outbound).
- Added an inline estimate note in **Apps Ribbon** mode on the Graph page (matching the Usage page disclaimer) clarifying that machine totals are measured from Windows NIC counters while per-app ribbons are apportioned estimates by open socket share. Hidden in **In / Out** mode where totals are directly measured.

## [1.0.36] - 2026-12-05

- Made main-process `seenAppsTouch().added` the cross-window authority for newly seen apps in `useNetworkMonitor.ts` (keeping the per-window `seenWinAppsRef` as a fast-path cache), preventing duplicate in-app alerts when Focus widgets are open alongside the main window.
- Updated the **"Why GlassShark?"** copy in `README.md`.

## [1.0.35] - 2026-12-05

- Extended the neutral blocking-impact layer (`explainAppImpact`) to every remaining app surface: **Graph** (expandable **Impact** / **Hide impact** row using `AppImpactPanel`), **World Map** (compact neutral inline block shown for both allowed and blocked safe apps), and **Inspect** (neutral 3-part stream context card).
- Removed remaining dead `pendingApps` and `'ask-to-connect'` type/state leftovers across `FirewallView`, `App`, `useNetworkMonitor`, and `types/network.ts`.
- Updated `README.md` with the new **"Why GlassShark?"** positioning copy and an embedded `Dropbox.exe` Process Inspector screenshot.

## [1.0.34] - 2026-12-05

- Finished removing leftover **Ask to Connect** UI surfaces: removed the unused **Hold & Ask to Connect** toggle under Tier 2 Behavioral Anomalies, the dead **Pending Ask-to-Connect Queue**, and stale `"Mode: Ask to Connect"` status labels.
- Automatically migrates any persisted `ask-to-connect` firewall mode from `v1.0.31` or earlier to `Click to Block` on launch.

## [1.0.33] - 2026-12-05

- Moved the seen-apps store from `localStorage` (600-entry FIFO cap) to a main-process `%APPDATA%\GlassShark\seen-apps.json` store with `lastSeenMs` timestamps, multi-window merge semantics, a 10,000-entry LRU cap, 180-day TTL pruning, split flush debouncing (2 s on new keys / 60 s on refreshes), and automatic one-time migration so daily apps and Visual Studio helpers stop re-alerting.
- Added two-tier **Notify on new app** Windows 11 desktop toasts (default: unsigned/unverified/flagged apps only; opt-in toggle for signed apps from known publishers) with 20-second burst coalescing, publisher grouping, a 6-toasts/hour cap, Snooze support, and click-to-inspect deep links straight to the Process Inspector drawer.
- Updated `README.md` to reflect the new blocking-impact guidance and two-tier new-app notifications.

## [1.0.32] - 2026-12-05

- Removed the unimplemented **Ask to Connect** mode from the Firewall mode selector and README until a dedicated notify-on-new-app workflow is built.
- Fixed Process Inspector gating so safe apps always show the neutral **AppImpactPanel** regardless of pending state.
- Added calibrated **Confidence: High / Medium / Low** grading to the static threat explainer (`ThreatExplanationPanel`), matching the AI Threat Analyst's graded verdicts so single weak signals never assert "high-confidence" or "block immediately."
- Removed the fabricated `Nx` egress byte ratio from `whyFlagged` in favor of an honest qualitative description.
- Added `appUserModelId: 'com.glassshark.monitor'` to GlassShark's Desktop shortcut creator so pinned taskbar shortcuts stay associated with the running app across updates.

## [1.0.31] - 2026-12-05

- Added a neutral **"What happens if you block this"** consequence panel (`AppImpactPanel`) for safe, signed applications in both the Process Inspector drawer and the Firewall Application Access Rules table (via an **Impact** toggle).
- Core Windows system binaries (`svchost.exe`, `lsass.exe`, `System`, `C:\Windows\*`) are clearly flagged **System-critical · Do not block**; Cloud Sync, updaters, Media, Communication, Browser, Development, and Unknown apps show plain-language network role, blocking impact, common reasons, and reversibility notes.
- Flagged and suspicious applications continue to show the red threat assessment panel unchanged.

## [1.0.30] - 2026-12-04

- Alerts now capture a point-in-time `processSnapshot` (binary, executable path, publisher, and digital signature) at the moment the alert fires, so the AI Threat Analyst and Alerts view keep full evidence even after transient processes exit.
- Exited-process alerts are clearly labeled **Exited** with a timestamped process details line and a working path-based **Block Executable Path** firewall action.
- Replaced the placeholder `win-pid-...` string in the Process Inspector's **SHA-256** field with real lazy, cached SHA-256 file hashing computed on demand when the drawer opens (with clean *Computing…* and *Unavailable* states for protected binaries).

## [1.0.29] - 2026-12-04

- Removed the light-blue unselected background tint on DNS rows in the Inspect packet stream so blue row highlighting is reserved strictly for the selected frame.
- Styled the **Hide AI** button in light amber (in both Alerts and the Threat Intervention popup) so it visually distinguishes closing the AI panel from the blue **Analyze** action.

## [1.0.28] - 2026-12-04

- Fixed blinking/jumping row highlights on the Inspect page when selecting a frame while live capture is running, and pinned the selected frame in the Protocol Dissector.
- Fixed the **DNS Traffic** quick filter in the Live Packet Stream by emitting live Windows DNS Client cache lookups as `DNS` frames (with a quick link to the full DNS Query Log).
- Fixed the Process Inspector drawer's close (`×`) button being partially covered by the Windows title bar controls in the top-right corner.

## [1.0.27] - 2026-12-04

- Real persistent usage history across reboots stored locally as append-only hourly JSONL archives (`%APPDATA%\GlassShark\history`) with per-adapter NIC counter deltas, VPN double-count protection, sleep-gap accounting, and 12-month default retention.
- Removed synthetic `7 Days` / `30 Days` usage multipliers and fixed the live session byte-integration interval. Usage totals now show **Measured** machine NIC counters alongside explicit observed coverage, per-app estimate disclosure, disk size / **Clear History**, and annotated CSV exports.
- Added native Windows 11 Toast notifications for new critical and warning alerts while GlassShark is minimized or unfocused (click a toast to jump straight to Alerts).
- Added a confirmation dialog before activating **Pause Internet** (since the IPv4 + IPv6 Windows Firewall lockdown persists after closing GlassShark); **Resume Internet** remains one-click.

## [1.0.26] - 2026-12-03

- Automatic updates now show a clear confirmation prompt with release notes and a live download/verify progress bar instead of silently closing and restarting GlassShark.
- Added **Update & Restart Now** and **Delay (Later)** options so updates never interrupt you mid-session.

## [1.0.25] - 2026-12-03

- Roughly 80% less CPU used by the Dashboard.
- The Global Map now resolves endpoints to city level, and detects both local and remote VPN connections.
- Fixed saved Dashboard tiles being rescaled when the window changed size programmatically.
- The "Expanded" view is now called "Normal."

## [1.0.24] - 2026-12-03

- Tray and taskbar alert badges now persist.
- Focus All desktop widgets.
- Fixed Dashboard tile drag and resize.
- "All" moved to the end of the Focus bar.
- Clearer Dashboard Locked/Unlocked label, with a hint explaining what it does.

## [1.0.23] - 2026-12-03

New: Dashboard.

- A single-window, magnetic snap-tile Dashboard with a detached, resizable nav bar.
- Multiple named dashboards, each remembering its own window size and position.
- Unit Lock scales tiles proportionally as you resize the window.
- Zero-margin perimeter Fit Window snap, and a draggable height for the Graph throughput row.
- Reset Layout moved into the Dashboard menu.

Focus mode:

- Focus widgets are now remembered per page for Graph, Map, Devices, Speed, Usage and Hardware.
- Mbps is now the default unit; fixed Map fullscreen.
- Speed test handles HTTP 429 from the test endpoint and remembers your last run.
- Larger hardware gauges, a network sparkline, and a minimum width for the usage donut.
- Fixed the upload phase using the wrong byte counter.

## [1.0.22] - 2026-12-02

- Fixed streaming on the 15m, 1h and 24h traffic graphs.
- Improved Y-axis scaling so throughput spikes no longer flatten the rest of the timeline.
- Added a MB/s ↔ Mbps toggle.

## [1.0.21] - 2026-12-02

Security hardening release.

- Updates now refuse to install unless the download's SHA-256 matches the published checksum. Previously a missing or unreadable `SHA256SUMS.txt` let the installer run unverified.
- Pause Internet now blocks IPv6 as well as IPv4. On a dual-stack connection, lockdown previously left IPv6 traffic untouched.
- AI Threat Analyst API keys are never written to disk in plaintext. If Windows DPAPI is unavailable, the key is kept in memory only instead of falling back to an unencrypted file.
- Alert metadata sent to an AI provider now has IP addresses redacted: public addresses are removed entirely, private addresses are masked to their subnet, and only the single endpoint you asked about is preserved.
- Removed the Google Fonts request from startup. GlassShark no longer makes any network request you didn't ask for. Fonts are bundled locally.
