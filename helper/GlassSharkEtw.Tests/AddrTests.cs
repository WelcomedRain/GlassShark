using System.Buffers.Binary;

namespace GlassShark.Etw;

// Compiles the SHIPPED FlowKey.cs, not a copy of it, so this tests the real
// address decoding rather than a reimplementation of what it ought to do.
internal static class AddrTest
{
    private static int _fail;

    private static void Check(string what, bool ok, string got)
    {
        Console.WriteLine($"{(ok ? "  ok  " : "  FAIL")}  {what,-44} {got}");
        if (!ok) _fail++;
    }

    // The provider reports IPv4 as a UInt32 whose little-endian bytes are the
    // dotted quad in order, so build the test values the same way.
    private static uint V4(byte a, byte b, byte c, byte d)
    {
        Span<byte> s = stackalloc byte[4] { a, b, c, d };
        return BinaryPrimitives.ReadUInt32LittleEndian(s);
    }

    private static Addr V6(params byte[] head)
    {
        var b = new byte[16];
        head.CopyTo(b, 0);
        return new Addr(b);
    }

    private static int Main()
    {
        Console.WriteLine("--- IPv4 decode ---");
        // The one value verified against a live capture on 2026-12-07.
        Check("4144277696 -> 192.168.4.247",
            new Addr(4144277696u).ToText() == "192.168.4.247",
            new Addr(4144277696u).ToText());
        Check("188257078 -> 54.147.56.11",
            new Addr(188257078u).ToText() == "54.147.56.11",
            new Addr(188257078u).ToText());
        Check("round-trip 10.0.0.1",
            new Addr(V4(10, 0, 0, 1)).ToText() == "10.0.0.1",
            new Addr(V4(10, 0, 0, 1)).ToText());
        Check("round-trip 255.255.255.255",
            new Addr(V4(255, 255, 255, 255)).ToText() == "255.255.255.255",
            new Addr(V4(255, 255, 255, 255)).ToText());

        Console.WriteLine("--- IPv4 multicast / broadcast ---");
        Check("224.0.0.251 (mDNS) is multicast",
            new Addr(V4(224, 0, 0, 251)).IsMulticastOrBroadcast, "224.0.0.251");
        Check("239.255.255.250 (SSDP) is multicast",
            new Addr(V4(239, 255, 255, 250)).IsMulticastOrBroadcast, "239.255.255.250");
        Check("224.0.0.0 lower bound is multicast",
            new Addr(V4(224, 0, 0, 0)).IsMulticastOrBroadcast, "224.0.0.0");
        Check("239.255.255.255 upper bound is multicast",
            new Addr(V4(239, 255, 255, 255)).IsMulticastOrBroadcast, "239.255.255.255");
        Check("255.255.255.255 is broadcast",
            new Addr(V4(255, 255, 255, 255)).IsMulticastOrBroadcast, "255.255.255.255");
        Check("223.255.255.255 just below range is NOT",
            !new Addr(V4(223, 255, 255, 255)).IsMulticastOrBroadcast, "223.255.255.255");
        Check("240.0.0.1 just above range is NOT",
            !new Addr(V4(240, 0, 0, 1)).IsMulticastOrBroadcast, "240.0.0.1");
        Check("192.168.4.247 is NOT",
            !new Addr(V4(192, 168, 4, 247)).IsMulticastOrBroadcast, "192.168.4.247");
        Check("54.147.56.11 is NOT",
            !new Addr(V4(54, 147, 56, 11)).IsMulticastOrBroadcast, "54.147.56.11");
        Check("127.0.0.1 is NOT",
            !new Addr(V4(127, 0, 0, 1)).IsMulticastOrBroadcast, "127.0.0.1");

        Console.WriteLine("--- IPv6 multicast ---");
        // ff02::fb is the mDNS group; Gene's run showed ff02: on 42 local rows.
        Check("ff02::fb (mDNS) is multicast",
            V6(0xff, 0x02).IsMulticastOrBroadcast, V6(0xff, 0x02).ToText());
        Check("fe80:: link-local is NOT",
            !V6(0xfe, 0x80).IsMulticastOrBroadcast, V6(0xfe, 0x80).ToText());
        Check("fd99:: ULA is NOT",
            !V6(0xfd, 0x99).IsMulticastOrBroadcast, V6(0xfd, 0x99).ToText());
        Check("2600:: global is NOT",
            !V6(0x26, 0x00).IsMulticastOrBroadcast, V6(0x26, 0x00).ToText());

        Console.WriteLine("--- unspecified ---");
        Check("Unspecified(false) renders 0.0.0.0",
            Addr.Unspecified(false).ToText() == "0.0.0.0", Addr.Unspecified(false).ToText());
        Check("Unspecified(true) renders ::",
            Addr.Unspecified(true).ToText() == "::", Addr.Unspecified(true).ToText());
        Check("v4 and v6 unspecified are DISTINCT keys",
            !Addr.Unspecified(false).Equals(Addr.Unspecified(true)), "not equal");
        Check("Unspecified is not itself multicast",
            !Addr.Unspecified(false).IsMulticastOrBroadcast &&
            !Addr.Unspecified(true).IsMulticastOrBroadcast, "neither");

        Console.WriteLine("--- FlowKey identity ---");
        var a = new FlowKey(10, 17, Addr.Unspecified(false), 5353, new Addr(V4(192, 168, 4, 9)), 5353);
        var b = new FlowKey(10, 17, Addr.Unspecified(false), 5353, new Addr(V4(192, 168, 4, 9)), 5353);
        var c = new FlowKey(10, 17, Addr.Unspecified(false), 5353, new Addr(V4(192, 168, 4, 8)), 5353);
        Check("equal keys are equal and hash equal",
            a.Equals(b) && a.GetHashCode() == b.GetHashCode(), "equal");
        Check("different sender is a different key", !a.Equals(c), "not equal");
        // A swapped pair must not collide, or sends and receives would merge wrongly.
        var fwd = new FlowKey(10, 6, new Addr(V4(192, 168, 4, 9)), 1000, new Addr(V4(8, 8, 8, 8)), 443);
        var rev = new FlowKey(10, 6, new Addr(V4(8, 8, 8, 8)), 443, new Addr(V4(192, 168, 4, 9)), 1000);
        Check("a reversed key is distinct", !fwd.Equals(rev), "distinct");

        Console.WriteLine();
        Console.WriteLine(_fail == 0 ? "ALL PASS" : $"{_fail} FAILED");
        return _fail == 0 ? 0 : 1;
    }
}
