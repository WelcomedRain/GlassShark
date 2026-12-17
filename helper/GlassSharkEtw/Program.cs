using System.Buffers.Binary;
using System.Globalization;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using static GlassShark.Etw.Native;

namespace GlassShark.Etw;

internal static class Program
{
    // Verified 2026-12-06 via: logman query providers "Microsoft-Windows-Kernel-Network"
    private static readonly Guid KernelNetwork = new("7DD42A49-5329-4832-8DFD-43D979153A88");
    private const ulong KW_IPV4 = 0x10, KW_IPV6 = 0x20;
    private const byte LEVEL_INFORMATIONAL = 4;

    private const string DefaultSessionName = "GlassSharkEtw";

    private static ulong _sessionHandle;
    private static ulong _traceHandle = INVALID_PROCESSTRACE_HANDLE;
    private static string _sessionName = DefaultSessionName;
    private static volatile bool _stopping;

    // Hot-path state. Swapped under lock once per bucket so the trace callback
    // never blocks on serialization. At 11,705 events/s (measured 2026-12-07)
    // nothing per-event may allocate or do IPC.
    private static readonly object _swap = new();
    private static Dictionary<FlowKey, Counters> _live = new(4096);
    private static long _eventsThisBucket;
    private static long _eventsTotal;

    /// <summary>
    /// Loopback events deliberately dropped. Reported rather than discarded
    /// silently: without it a filter bug looks identical to a quiet machine,
    /// and "we saw nothing locally" cannot be told from "we threw it away".
    /// </summary>
    private static long _loopbackEventsTotal;

    private static readonly Encoding Utf8NoBom = new UTF8Encoding(false);
    private static Stream _stdout = null!;

    private static int Main(string[] args)
    {
        _stdout = Console.OpenStandardOutput();

        int intervalMs = 1000;
        for (int i = 0; i < args.Length; i++)
        {
            switch (args[i])
            {
                case "--interval-ms" when i + 1 < args.Length:
                    if (!int.TryParse(args[++i], NumberStyles.Integer, CultureInfo.InvariantCulture, out intervalMs))
                        return Fatal("unknown", "--interval-ms must be an integer");
                    break;
                case "--session-name" when i + 1 < args.Length:
                    _sessionName = args[++i];
                    break;
                case "--self-test":
                    return SelfTest();
                case "--help" or "-h":
                    Console.Error.WriteLine("glassshark-etw [--interval-ms N] [--session-name NAME]");
                    Console.Error.WriteLine("NDJSON on stdout. Requires Administrator.");
                    Console.Error.WriteLine("--self-test checks address classification; needs no privileges.");
                    return 0;
                default:
                    return Fatal("unknown", $"unrecognised argument: {args[i]}");
            }
        }
        if (intervalMs < 100 || intervalMs > 60_000)
            return Fatal("unknown", "--interval-ms must be between 100 and 60000");

        if (!OperatingSystem.IsWindowsVersionAtLeast(10))
            return Fatal("unsupported_os", "Windows 10 or later is required");

        if (!IsElevated())
            return Fatal("not_elevated",
                "Creating an ETW session requires Administrator. " +
                "GlassShark must fall back to the estimate path.");

        // ETW sessions outlive the process that created them, so a previous
        // crash leaves one running and the next StartTrace fails with
        // ERROR_ALREADY_EXISTS. Stop unconditionally; ignore "not found".
        StopExistingSession();

        int rc = StartSession();
        if (rc != ERROR_SUCCESS)
            return Fatal("session_start_failed", $"StartTrace failed with {rc}");

        rc = EnableTraceEx2(_sessionHandle, in KernelNetwork,
                            EVENT_CONTROL_CODE_ENABLE_PROVIDER,
                            LEVEL_INFORMATIONAL, KW_IPV4 | KW_IPV6, 0, 0, IntPtr.Zero);
        if (rc != ERROR_SUCCESS)
        {
            StopExistingSession();
            return Fatal("provider_unavailable", $"EnableTraceEx2 failed with {rc}");
        }

        Console.CancelKeyPress += (_, e) => { e.Cancel = true; BeginStop(); };
        AppDomain.CurrentDomain.ProcessExit += (_, _) => BeginStop();

        // The parent dying must not leave an orphaned ETW session behind.
        var stdinWatch = new Thread(WatchParent) { IsBackground = true };
        stdinWatch.Start();

        var consumer = new Thread(ConsumeTrace) { IsBackground = true, Priority = ThreadPriority.AboveNormal };
        consumer.Start();

        try
        {
            while (!_stopping)
            {
                Thread.Sleep(intervalMs);
                EmitBucket(intervalMs);
            }
        }
        finally
        {
            Shutdown();
        }
        return 0;
    }

    /// <summary>
    /// Checks address classification without needing an ETW session, so CI can
    /// run it on every build. The loopback predicate reads a little-endian
    /// dotted quad and two 64-bit halves of a v6 address by hand; the cases
    /// below are the ones that catch a wrong-endian or half-checked rewrite.
    /// </summary>
    private static int SelfTest()
    {
        int failed = 0;

        void Check(string label, bool actual, bool expected)
        {
            if (actual == expected) return;
            Console.Error.WriteLine($"FAIL {label}: expected {expected}, got {actual}");
            failed++;
        }

        static Addr V4(string dotted) =>
            new(BinaryPrimitives.ReadUInt32LittleEndian(
                System.Net.IPAddress.Parse(dotted).GetAddressBytes()));

        static Addr V6(string text)
        {
            Span<byte> b = stackalloc byte[16];
            if (!System.Net.IPAddress.Parse(text).TryWriteBytes(b, out _))
                throw new ArgumentException(text);
            return new Addr(b);
        }

        // The whole 127.0.0.0/8 block is loopback.
        foreach (var a in new[] { "127.0.0.1", "127.0.0.2", "127.1.2.3", "127.255.255.254" })
            Check($"v4 {a}", V4(a).IsLoopback, true);

        // 1.0.0.127 and 192.168.0.127 end in 127. Reading the quad big-endian
        // flags both as loopback and silently deletes ordinary traffic.
        foreach (var a in new[] { "192.168.1.50", "10.0.0.1", "8.8.8.8", "0.0.0.0",
                                  "255.255.255.255", "126.255.255.255", "128.0.0.1",
                                  "1.0.0.127", "192.168.0.127" })
            Check($"v4 {a}", V4(a).IsLoopback, false);

        Check("v6 ::1", V6("::1").IsLoopback, true);
        Check("v6 ::ffff:127.0.0.1", V6("::ffff:127.0.0.1").IsLoopback, true);
        Check("v6 ::ffff:127.0.0.5", V6("::ffff:127.0.0.5").IsLoopback, true);

        // fe80::1 and 2600::1 carry the SAME low 64 bits as ::1. Checking only
        // that half treats a link-local peer and a public v6 host as loopback.
        foreach (var a in new[] { "::", "::2", "fe80::1", "2600::1", "ff02::fb",
                                  "::ffff:192.168.1.1" })
            Check($"v6 {a}", V6(a).IsLoopback, false);

        // Guard the neighbouring predicate too: a rewrite that widened the
        // loopback test could easily catch multicast by accident.
        Check("v4 224.0.0.251 multicast", V4("224.0.0.251").IsMulticastOrBroadcast, true);
        Check("v4 224.0.0.251 loopback", V4("224.0.0.251").IsLoopback, false);
        Check("v6 ff02::fb multicast", V6("ff02::fb").IsMulticastOrBroadcast, true);
        Check("v4 192.168.1.50 multicast", V4("192.168.1.50").IsMulticastOrBroadcast, false);

        if (failed > 0)
        {
            Console.Error.WriteLine($"self-test FAILED: {failed} case(s)");
            return 1;
        }
        Console.Error.WriteLine("self-test OK");
        return 0;
    }

    private static bool IsElevated()
    {
        using var identity = WindowsIdentity.GetCurrent();
        return new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
    }

    private static unsafe int StartSession()
    {
        int nameBytes = (_sessionName.Length + 1) * sizeof(char);
        int structSize = Marshal.SizeOf<EVENT_TRACE_PROPERTIES>();
        int total = structSize + nameBytes;

        IntPtr buf = Marshal.AllocHGlobal(total);
        new Span<byte>((void*)buf, total).Clear();

        var props = new EVENT_TRACE_PROPERTIES
        {
            Wnode = new WNODE_HEADER
            {
                BufferSize = (uint)total,
                Guid = Guid.Empty,          // let ETW assign
                ClientContext = 1,          // QPC timestamps
                Flags = 0x00020000          // WNODE_FLAG_TRACED_GUID
            },
            // KB per buffer. 1024 here (1 MB) reserved 64 MB up front and
            // showed up as a 73 MB peak working set on 2026-12-07 for a
            // process holding 48 flows. 64 KB is the conventional size; the
            // ceiling still allows 20 MB under pressure, and ETW grows into
            // it only when the consumer falls behind.
            BufferSize = 64,
            MinimumBuffers = 64,            // 4 MB steady state
            MaximumBuffers = 320,           // 20 MB ceiling
            LogFileMode = EVENT_TRACE_REAL_TIME_MODE,
            FlushTimer = 1,
            LogFileNameOffset = 0,
            LoggerNameOffset = (uint)structSize
        };
        Marshal.StructureToPtr(props, buf, false);

        try
        {
            return StartTrace(out _sessionHandle, _sessionName, buf);
        }
        finally
        {
            Marshal.FreeHGlobal(buf);
        }
    }

    private static unsafe void StopExistingSession()
    {
        int nameBytes = (_sessionName.Length + 1) * sizeof(char);
        int structSize = Marshal.SizeOf<EVENT_TRACE_PROPERTIES>();
        int total = structSize + nameBytes;

        IntPtr buf = Marshal.AllocHGlobal(total);
        try
        {
            new Span<byte>((void*)buf, total).Clear();
            var props = new EVENT_TRACE_PROPERTIES
            {
                Wnode = new WNODE_HEADER { BufferSize = (uint)total },
                LoggerNameOffset = (uint)structSize
            };
            Marshal.StructureToPtr(props, buf, false);
            ControlTrace(0, _sessionName, buf, EVENT_TRACE_CONTROL_STOP);
        }
        finally
        {
            Marshal.FreeHGlobal(buf);
        }
    }

    private static void WatchParent()
    {
        // Electron closes the helper's stdin when it exits. Read returning 0
        // means the parent is gone.
        try
        {
            using var stdin = Console.OpenStandardInput();
            var scratch = new byte[64];
            while (!_stopping)
            {
                int n = stdin.Read(scratch, 0, scratch.Length);
                if (n == 0) break;
            }
        }
        catch { /* parent gone */ }
        BeginStop();
    }

    private static void BeginStop()
    {
        if (_stopping) return;
        _stopping = true;
    }

    private static void Shutdown()
    {
        _stopping = true;
        if (_traceHandle != INVALID_PROCESSTRACE_HANDLE)
        {
            CloseTrace(_traceHandle);
            _traceHandle = INVALID_PROCESSTRACE_HANDLE;
        }
        if (_sessionHandle != 0)
        {
            EnableTraceEx2(_sessionHandle, in KernelNetwork,
                           EVENT_CONTROL_CODE_DISABLE_PROVIDER, 0, 0, 0, 0, IntPtr.Zero);
        }
        StopExistingSession();
    }

    private static PEVENT_RECORD_CALLBACK? _callbackRef;

    private static void ConsumeTrace()
    {
        _callbackRef = OnEvent;   // keep alive for the duration of ProcessTrace

        var logfile = new EVENT_TRACE_LOGFILEW
        {
            LoggerName = Marshal.StringToHGlobalUni(_sessionName),
            ProcessTraceMode = PROCESS_TRACE_MODE_REAL_TIME | PROCESS_TRACE_MODE_EVENT_RECORD,
            EventCallback = Marshal.GetFunctionPointerForDelegate(_callbackRef)
        };

        _traceHandle = OpenTrace(ref logfile);
        if (_traceHandle == INVALID_PROCESSTRACE_HANDLE)
        {
            Console.Error.WriteLine($"OpenTrace failed: {Marshal.GetLastWin32Error()}");
            BeginStop();
            return;
        }

        // Blocks until CloseTrace is called from Shutdown.
        ProcessTrace(new[] { _traceHandle }, 1, IntPtr.Zero, IntPtr.Zero);
        BeginStop();
    }

    // ---------------------------------------------------------------------
    // Hot path. Measured 11,705 events/s at ~780 Mbps; aggregate here, never
    // queue, never allocate per event.
    //
    // Payload layout verified 2026-12-07 against a live capture read by the
    // Windows event parser:
    //   IPv4: PID u32 @0, size u32 @4, daddr u32 @8, saddr u32 @12,
    //         dport u16 @16, sport u16 @18
    //   IPv6: PID u32 @0, size u32 @4, daddr 16B @8, saddr 16B @24,
    //         dport u16 @40, sport u16 @42
    // Which side is this machine depends on the PROTOCOL, not the direction:
    //   TCP (all four ids): saddr/sport is local in both directions, because
    //     the fields describe the connection. Confirmed by dport 47873 =>
    //     0x01BB => 443 against an ephemeral sport.
    //   UDP sent (42/58): saddr/sport is local, same as TCP.
    //   UDP received (43/59): saddr/sport is the REMOTE sender, because a
    //     datagram has no connection and the fields describe the datagram.
    //     Confirmed 2026-12-07; see the swap comment inside OnEvent.
    // ---------------------------------------------------------------------
    private static unsafe void OnEvent(ref EVENT_RECORD record)
    {
        ushort id = record.EventHeader.EventDescriptor.Id;

        // TCPCOPY (18/34) mirrors received bytes at a measured ratio of
        // 0.9999. Summing it double-counts every byte downloaded. Never
        // include it in any total.
        int dir;        // +1 received, -1 sent
        bool retrans = false;
        bool v6;
        byte proto;
        // True where saddr/sport holds the REMOTE end, so the two must be
        // swapped before aggregating. See the swap comment below for why this
        // is set only on received UDP.
        bool swap = false;

        switch (id)
        {
            case 10: dir = -1; v6 = false; proto = 6; break;   // TCPv4 sent
            case 11: dir = +1; v6 = false; proto = 6; break;   // TCPv4 received
            case 26: dir = -1; v6 = true; proto = 6; break;    // TCPv6 sent
            case 27: dir = +1; v6 = true; proto = 6; break;    // TCPv6 received
            case 42: dir = -1; v6 = false; proto = 17; break;  // UDPv4 sent
            case 43: dir = +1; v6 = false; proto = 17; swap = true; break;  // UDPv4 received
            case 58: dir = -1; v6 = true; proto = 17; break;   // UDPv6 sent
            case 59: dir = +1; v6 = true; proto = 17; swap = true; break;   // UDPv6 received
            case 14: dir = -1; v6 = false; proto = 6; retrans = true; break;
            case 30: dir = -1; v6 = true; proto = 6; retrans = true; break;
            default: return;                                   // includes 18/34
        }

        int need = v6 ? 44 : 20;
        if (record.UserDataLength < need || record.UserData == IntPtr.Zero) return;

        var data = new ReadOnlySpan<byte>((void*)record.UserData, record.UserDataLength);

        uint pid = BinaryPrimitives.ReadUInt32LittleEndian(data);
        uint size = BinaryPrimitives.ReadUInt32LittleEndian(data[4..]);

        // Field offsets, identical across TCPv4 and UDPv4 and confirmed against
        // the provider manifest: PID@0, size@4, daddr@8, saddr@12, dport@16,
        // sport@18. IPv6 widens the addresses: daddr@8(16), saddr@24(16),
        // dport@40, sport@42.
        int sAddrOff = v6 ? 24 : 12;
        int sPortOff = v6 ? 42 : 18;
        const int dAddrOff = 8;
        int dPortOff = v6 ? 40 : 16;

        // WHICH SIDE IS THIS MACHINE.
        //
        // TCP names these fields relative to the CONNECTION, so saddr/sport is
        // the local end in both directions — measured 2026-12-07 on a 2.94 GB
        // download (dport 47873 => 0x01BB => 443 against an ephemeral sport).
        //
        // A UDP datagram has no connection, so the fields are named relative to
        // the DATAGRAM. On a SENT datagram that still puts this machine in
        // saddr, but on a RECEIVED one saddr is the remote sender. Measured
        // 2026-12-07: 14 of 14 reversed rows were UDP inbound, carrying local
        // port 443 against an ephemeral remote port (QUIC) and local port 53 in
        // svchost (DNS replies).
        //
        // Reading these the TCP way did more than mislabel endpoints: it filed
        // each UDP flow's receives under a different key from its sends, so one
        // flow became two rows, each unidirectional, and QUIC's bytes were
        // attributed to an ephemeral port instead of 443.
        int lAddrOff = swap ? dAddrOff : sAddrOff;
        int lPortOff = swap ? dPortOff : sPortOff;
        int rAddrOff = swap ? sAddrOff : dAddrOff;
        int rPortOff = swap ? sPortOff : dPortOff;

        Addr local, remote;
        if (v6)
        {
            local  = new Addr(data.Slice(lAddrOff, 16));
            remote = new Addr(data.Slice(rAddrOff, 16));
        }
        else
        {
            local  = new Addr(BinaryPrimitives.ReadUInt32LittleEndian(data[lAddrOff..]));
            remote = new Addr(BinaryPrimitives.ReadUInt32LittleEndian(data[rAddrOff..]));
        }

        // A received MULTICAST datagram has no local address in it at all:
        // daddr is the group (224.0.0.0/4, or ff00::/8), saddr is the sender.
        // Measured 2026-12-07 — mDNS rows on lport 5353/rport 5353, and IPv6
        // rows whose local prefix read ff02:, which is the mDNS group itself.
        // The swap above is still right about which side is remote; it is only
        // the local ADDRESS that the provider does not carry. Say so with the
        // unspecified address rather than claim this host owns the group. The
        // local PORT is real — it is the port the socket is bound to.
        if (swap && local.IsMulticastOrBroadcast) local = Addr.Unspecified(v6);

        // Loopback is local IPC, not internet traffic, and the app treats every
        // byte that reaches it as the latter — Usage totals, per-host and
        // per-country breakdowns, and "what happens if you block this" are all
        // internet-facing. The socket path already drops loopback
        // (windowsBridge.cjs filters it out of Get-NetTCPConnection), so
        // counting it here would make the two paths disagree about the same
        // machine.
        //
        // Dropping it is also the arithmetically correct choice. The provider
        // reports each loopback transfer twice, so the bytes were already being
        // double-counted; and where a process routes through a local proxy, the
        // app->proxy leg and the proxy->internet leg are the SAME bytes, which
        // counted together would push a machine total above what the NIC saw.
        //
        // Measured 2026-12-13 on an idle machine: 497,169 bytes of real
        // loopback in 30 seconds against 420,742 bytes of actual wire traffic.
        // CoordinatorService alone contributed 398,225 of it and talked to
        // nothing on the internet, which made it the top network consumer in
        // the Apps ribbon.
        //
        // Dropped here rather than in Electron so the bytes never enter a
        // bucket, never cross stdout, and cannot be double-counted downstream.
        if (local.IsLoopback || remote.IsLoopback)
        {
            Interlocked.Increment(ref _loopbackEventsTotal);
            return;
        }

        var key = new FlowKey(pid, proto, local, ReadPort(data, lPortOff), remote, ReadPort(data, rPortOff));

        lock (_swap)
        {
            ref var c = ref CollectionsMarshal.GetValueRefOrAddDefault(_live, key, out _);
            if (dir > 0) { c.InBytes += size; c.InEvents++; }
            else if (retrans) { c.RetransBytes += size; c.RetransEvents++; }
            else { c.OutBytes += size; c.OutEvents++; }
            _eventsThisBucket++;
            _eventsTotal++;
        }
    }

    /// <summary>
    /// Ports are carried in network byte order while the addresses beside them
    /// are not, so these alone need swapping. Verified 2026-12-07: dport 47873
    /// is 0x01BB byteswapped, which is 443.
    /// </summary>
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private static ushort ReadPort(ReadOnlySpan<byte> data, int offset) =>
        BinaryPrimitives.ReverseEndianness(BinaryPrimitives.ReadUInt16LittleEndian(data[offset..]));

    private static void EmitBucket(int durationMs)
    {
        Dictionary<FlowKey, Counters> snapshot;
        long evts;
        lock (_swap)
        {
            snapshot = _live;
            evts = _eventsThisBucket;
            _live = new Dictionary<FlowKey, Counters>(Math.Max(256, snapshot.Count * 2));
            _eventsThisBucket = 0;
        }

        long ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var sb = new StringBuilder(Math.Max(256, snapshot.Count * 120));

        sb.Append("{\"t\":\"net\",\"ts\":").Append(ts)
          .Append(",\"dur\":").Append(durationMs).Append(",\"rows\":[");

        bool first = true;
        foreach (var (k, c) in snapshot)
        {
            if (c.InBytes == 0 && c.OutBytes == 0 && c.RetransBytes == 0) continue;
            if (!first) sb.Append(',');
            first = false;
            sb.Append("{\"pid\":").Append(k.Pid)
              .Append(",\"p\":").Append(k.Proto)
              .Append(",\"la\":\"").Append(k.Local.ToText()).Append('"')
              .Append(",\"lp\":").Append(k.LocalPort)
              .Append(",\"ra\":\"").Append(k.Remote.ToText()).Append('"')
              .Append(",\"rp\":").Append(k.RemotePort)
              .Append(",\"in\":").Append(c.InBytes)
              .Append(",\"out\":").Append(c.OutBytes)
              .Append(",\"ie\":").Append(c.InEvents)
              .Append(",\"oe\":").Append(c.OutEvents);
            // Retransmits measured at zero over 2.9 GB on a clean wired link
            // (2026-12-07), but not proven impossible. Report separately so a
            // byte is never silently counted twice, and never folded into out.
            if (c.RetransBytes != 0)
                sb.Append(",\"rx\":").Append(c.RetransBytes).Append(",\"rxe\":").Append(c.RetransEvents);
            sb.Append('}');
        }
        sb.Append("]}\n");

        sb.Append("{\"t\":\"stat\",\"ts\":").Append(ts)
          .Append(",\"evts\":").Append(evts)
          .Append(",\"rows\":").Append(snapshot.Count)
          .Append(",\"lost\":").Append(QueryEventsLost())
          .Append(",\"lbDropped\":").Append(Interlocked.Read(ref _loopbackEventsTotal))
          .Append(",\"rssMb\":").Append(Environment.WorkingSet / (1024 * 1024))
          .Append("}\n");

        WriteOut(sb.ToString());
    }

    /// <summary>
    /// ETW's own dropped-event counter. An honesty field, not telemetry: if
    /// this is non-zero the byte totals are low, and the app must say so
    /// rather than present a shortfall as measured fact.
    /// </summary>
    private static unsafe uint QueryEventsLost()
    {
        if (_sessionHandle == 0) return 0;
        int structSize = Marshal.SizeOf<EVENT_TRACE_PROPERTIES>();
        int total = structSize + (_sessionName.Length + 1) * sizeof(char);
        IntPtr buf = Marshal.AllocHGlobal(total);
        try
        {
            new Span<byte>((void*)buf, total).Clear();
            var props = new EVENT_TRACE_PROPERTIES
            {
                Wnode = new WNODE_HEADER { BufferSize = (uint)total },
                LoggerNameOffset = (uint)structSize
            };
            Marshal.StructureToPtr(props, buf, false);
            if (ControlTrace(_sessionHandle, null, buf, EVENT_TRACE_CONTROL_QUERY) != ERROR_SUCCESS)
                return 0;
            var read = Marshal.PtrToStructure<EVENT_TRACE_PROPERTIES>(buf);
            return read.EventsLost + read.RealTimeBuffersLost;
        }
        catch { return 0; }
        finally { Marshal.FreeHGlobal(buf); }
    }

    private static int Fatal(string code, string msg)
    {
        WriteOut("{\"t\":\"fatal\",\"code\":\"" + code + "\",\"msg\":\"" + Escape(msg) + "\"}\n");
        return code switch
        {
            "not_elevated" => 2,
            "unsupported_os" => 3,
            "provider_unavailable" => 4,
            "session_start_failed" => 5,
            _ => 1
        };
    }

    private static string Escape(string s) =>
        s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\n", " ").Replace("\r", " ");

    private static void WriteOut(string s)
    {
        byte[] bytes = Utf8NoBom.GetBytes(s);
        _stdout.Write(bytes, 0, bytes.Length);
        _stdout.Flush();
    }
}
