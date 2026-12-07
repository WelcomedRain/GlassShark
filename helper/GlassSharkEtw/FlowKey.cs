using System.Buffers.Binary;
using System.Runtime.InteropServices;

namespace GlassShark.Etw;

/// <summary>
/// An IPv4 or IPv6 address held inline, so the hot path allocates nothing per
/// event. IPv4 is stored in the low 4 bytes with <see cref="IsV6"/> false.
/// </summary>
[StructLayout(LayoutKind.Sequential)]
internal readonly struct Addr : IEquatable<Addr>
{
    private readonly ulong _hi;
    private readonly ulong _lo;
    private readonly bool _v6;

    internal bool IsV6 => _v6;

    /// <summary>IPv4, as the provider reports it: a UInt32 whose little-endian
    /// bytes are the dotted quad in order. Verified 2026-12-07 — 4144277696
    /// decodes to 192.168.4.247.</summary>
    internal Addr(uint v4)
    {
        _hi = v4;
        _lo = 0;
        _v6 = false;
    }

    internal Addr(ReadOnlySpan<byte> v6)
    {
        _hi = BinaryPrimitives.ReadUInt64LittleEndian(v6);
        _lo = BinaryPrimitives.ReadUInt64LittleEndian(v6[8..]);
        _v6 = true;
    }

    /// <summary>
    /// A group or broadcast address, never a host. Measured 2026-12-07: a
    /// received mDNS datagram carries the group in <c>daddr</c>, confirmed
    /// directly by IPv6 rows whose local prefix read <c>ff02:</c>.
    /// </summary>
    internal bool IsMulticastOrBroadcast
    {
        get
        {
            if (_v6) return (_hi & 0xFF) == 0xFF;          // ff00::/8
            uint firstOctet = (uint)_hi & 0xFF;            // dotted quad is little-endian
            return (firstOctet >= 224 && firstOctet <= 239) // 224.0.0.0/4
                || (uint)_hi == 0xFFFFFFFFu;                // 255.255.255.255
        }
    }

    private static readonly Addr UnspecifiedV6 = new(new byte[16]);

    /// <summary>
    /// 0.0.0.0 or ::, meaning "this host, address not reported". Used where the
    /// provider genuinely does not carry a local address — a received multicast
    /// datagram names the group, not the receiver. Honest about the gap rather
    /// than passing a group address off as this machine's.
    /// </summary>
    internal static Addr Unspecified(bool v6) => v6 ? UnspecifiedV6 : default;

    internal string ToText()
    {
        if (!_v6)
        {
            uint v = (uint)_hi;
            return string.Create(15, v, static (span, value) =>
            {
                Span<byte> b = stackalloc byte[4];
                BinaryPrimitives.WriteUInt32LittleEndian(b, value);
                int pos = 0;
                for (int i = 0; i < 4; i++)
                {
                    if (i > 0) span[pos++] = '.';
                    int n = b[i];
                    if (n >= 100) span[pos++] = (char)('0' + n / 100);
                    if (n >= 10) span[pos++] = (char)('0' + n / 10 % 10);
                    span[pos++] = (char)('0' + n % 10);
                }
                span[pos..].Fill('\0');
            }).TrimEnd('\0');
        }

        Span<byte> bytes = stackalloc byte[16];
        BinaryPrimitives.WriteUInt64LittleEndian(bytes, _hi);
        BinaryPrimitives.WriteUInt64LittleEndian(bytes[8..], _lo);
        return new System.Net.IPAddress(bytes).ToString();
    }

    public bool Equals(Addr other) => _hi == other._hi && _lo == other._lo && _v6 == other._v6;
    public override bool Equals(object? obj) => obj is Addr a && Equals(a);
    public override int GetHashCode() => HashCode.Combine(_hi, _lo, _v6);
}

/// <summary>
/// Aggregation key: one row per (process, protocol, local endpoint, remote
/// endpoint). Measured 157 distinct tuples across 21 processes at full load
/// (2026-12-07), so cardinality is not a concern.
/// </summary>
internal readonly struct FlowKey : IEquatable<FlowKey>
{
    internal readonly uint Pid;
    internal readonly byte Proto;
    internal readonly Addr Local;
    internal readonly ushort LocalPort;
    internal readonly Addr Remote;
    internal readonly ushort RemotePort;

    internal FlowKey(uint pid, byte proto, Addr local, ushort localPort, Addr remote, ushort remotePort)
    {
        Pid = pid; Proto = proto;
        Local = local; LocalPort = localPort;
        Remote = remote; RemotePort = remotePort;
    }

    public bool Equals(FlowKey o) =>
        Pid == o.Pid && Proto == o.Proto && LocalPort == o.LocalPort &&
        RemotePort == o.RemotePort && Local.Equals(o.Local) && Remote.Equals(o.Remote);

    public override bool Equals(object? obj) => obj is FlowKey k && Equals(k);

    public override int GetHashCode()
    {
        var h = new HashCode();
        h.Add(Pid); h.Add(Proto); h.Add(LocalPort); h.Add(RemotePort);
        h.Add(Local); h.Add(Remote);
        return h.ToHashCode();
    }
}

internal struct Counters
{
    internal long InBytes, OutBytes, RetransBytes;
    internal int InEvents, OutEvents, RetransEvents;
}
