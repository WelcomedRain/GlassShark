using System.Runtime.InteropServices;

namespace GlassShark.Etw;

/// <summary>
/// Raw P/Invoke for the ETW controller and consumer APIs.
///
/// Deliberately NOT the TraceEvent NuGet package: that pulls a managed
/// dependency tree into what must stay a single self-contained exe, and its
/// per-event object model allocates on a path that measured 11,705 events/s
/// on a ~780 Mbps link (2026-12-07 capture). We read the payload bytes
/// directly instead.
/// </summary>
internal static class Native
{
    internal const int ERROR_SUCCESS = 0;
    internal const int ERROR_ALREADY_EXISTS = 183;
    internal const int ERROR_WMI_INSTANCE_NOT_FOUND = 4201;

    // EVENT_TRACE_PROPERTIES.LogFileMode
    internal const uint EVENT_TRACE_REAL_TIME_MODE = 0x00000100;

    // EVENT_TRACE_LOGFILE.ProcessTraceMode
    internal const uint PROCESS_TRACE_MODE_REAL_TIME = 0x00000100;
    internal const uint PROCESS_TRACE_MODE_EVENT_RECORD = 0x10000000;

    // ControlTrace codes
    internal const uint EVENT_TRACE_CONTROL_STOP = 1;
    internal const uint EVENT_TRACE_CONTROL_QUERY = 0;

    // EnableTraceEx2 codes
    internal const uint EVENT_CONTROL_CODE_DISABLE_PROVIDER = 0;
    internal const uint EVENT_CONTROL_CODE_ENABLE_PROVIDER = 1;

    internal const ulong INVALID_PROCESSTRACE_HANDLE = 0xFFFFFFFFFFFFFFFF;

    [StructLayout(LayoutKind.Sequential)]
    internal struct WNODE_HEADER
    {
        internal uint BufferSize;
        internal uint ProviderId;
        internal ulong HistoricalContext;
        internal long TimeStamp;
        internal Guid Guid;
        internal uint ClientContext;
        internal uint Flags;
    }

    /// <summary>
    /// Followed in memory by the logger-name buffer. Always allocate
    /// sizeof(EVENT_TRACE_PROPERTIES) + room for the name, and set
    /// LoggerNameOffset accordingly — the API writes the name into that slack.
    /// </summary>
    [StructLayout(LayoutKind.Sequential)]
    internal struct EVENT_TRACE_PROPERTIES
    {
        internal WNODE_HEADER Wnode;
        internal uint BufferSize;
        internal uint MinimumBuffers;
        internal uint MaximumBuffers;
        internal uint MaximumFileSize;
        internal uint LogFileMode;
        internal uint FlushTimer;
        internal uint EnableFlags;
        internal int AgeLimit;
        internal uint NumberOfBuffers;
        internal uint FreeBuffers;
        internal uint EventsLost;
        internal uint BuffersWritten;
        internal uint LogBuffersLost;
        internal uint RealTimeBuffersLost;
        internal IntPtr LoggerThreadId;
        internal uint LogFileNameOffset;
        internal uint LoggerNameOffset;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct EVENT_DESCRIPTOR
    {
        internal ushort Id;
        internal byte Version;
        internal byte Channel;
        internal byte Level;
        internal byte Opcode;
        internal ushort Task;
        internal ulong Keyword;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct EVENT_HEADER
    {
        internal ushort Size;
        internal ushort HeaderType;
        internal ushort Flags;
        internal ushort EventProperty;
        internal uint ThreadId;
        internal uint ProcessId;
        internal long TimeStamp;
        internal Guid ProviderId;
        internal EVENT_DESCRIPTOR EventDescriptor;
        internal ulong ProcessorTime;   // union { KernelTime, UserTime }
        internal Guid ActivityId;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct ETW_BUFFER_CONTEXT
    {
        internal byte ProcessorNumber;
        internal byte Alignment;
        internal ushort LoggerId;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct EVENT_RECORD
    {
        internal EVENT_HEADER EventHeader;
        internal ETW_BUFFER_CONTEXT BufferContext;
        internal ushort ExtendedDataCount;
        internal ushort UserDataLength;
        internal IntPtr ExtendedData;
        internal IntPtr UserData;
        internal IntPtr UserContext;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct EVENT_TRACE_HEADER
    {
        internal ushort Size;
        internal ushort FieldTypeFlags;
        internal uint VersionUnion;
        internal uint ThreadId;
        internal uint ProcessId;
        internal long TimeStamp;
        internal Guid Guid;
        internal uint KernelTime;
        internal uint UserTime;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct EVENT_TRACE
    {
        internal EVENT_TRACE_HEADER Header;
        internal uint InstanceId;
        internal uint ParentInstanceId;
        internal Guid ParentGuid;
        internal IntPtr MofData;
        internal uint MofLength;
        internal uint ClientContext;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct SYSTEMTIME
    {
        internal ushort Year, Month, DayOfWeek, Day, Hour, Minute, Second, Milliseconds;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    internal struct TIME_ZONE_INFORMATION
    {
        internal int Bias;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] internal string StandardName;
        internal SYSTEMTIME StandardDate;
        internal int StandardBias;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] internal string DaylightName;
        internal SYSTEMTIME DaylightDate;
        internal int DaylightBias;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct TRACE_LOGFILE_HEADER
    {
        internal uint BufferSize;
        internal uint Version;
        internal uint ProviderVersion;
        internal uint NumberOfProcessors;
        internal long EndTime;
        internal uint TimerResolution;
        internal uint MaximumFileSize;
        internal uint LogFileMode;
        internal uint BuffersWritten;
        internal Guid LogInstanceGuid;      // union with StartBuffers/PointerSize/...
        internal IntPtr LoggerName;
        internal IntPtr LogFileName;
        internal TIME_ZONE_INFORMATION TimeZone;
        internal long BootTime;
        internal long PerfFreq;
        internal long StartTime;
        internal uint ReservedFlags;
        internal uint BuffersLost;
    }

    internal delegate void PEVENT_RECORD_CALLBACK(ref EVENT_RECORD record);
    internal delegate uint PEVENT_TRACE_BUFFER_CALLBACK(IntPtr logfile);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    internal struct EVENT_TRACE_LOGFILEW
    {
        internal IntPtr LogFileName;
        internal IntPtr LoggerName;
        internal long CurrentTime;
        internal uint BuffersRead;
        internal uint ProcessTraceMode;     // union with LogFileMode
        internal EVENT_TRACE CurrentEvent;
        internal TRACE_LOGFILE_HEADER LogfileHeader;
        internal IntPtr BufferCallback;
        internal uint BufferSize;
        internal uint Filled;
        internal uint EventsLost;
        internal IntPtr EventCallback;      // union: we always use EventRecordCallback
        internal uint IsKernelTrace;
        internal IntPtr Context;
    }

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, EntryPoint = "StartTraceW", SetLastError = false)]
    internal static extern int StartTrace(out ulong sessionHandle, string sessionName, IntPtr properties);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, EntryPoint = "ControlTraceW", SetLastError = false)]
    internal static extern int ControlTrace(ulong sessionHandle, string? sessionName, IntPtr properties, uint controlCode);

    [DllImport("advapi32.dll", SetLastError = false)]
    internal static extern int EnableTraceEx2(
        ulong sessionHandle, in Guid providerId, uint controlCode,
        byte level, ulong matchAnyKeyword, ulong matchAllKeyword,
        uint timeout, IntPtr enableParameters);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, EntryPoint = "OpenTraceW", SetLastError = true)]
    internal static extern ulong OpenTrace(ref EVENT_TRACE_LOGFILEW logfile);

    [DllImport("advapi32.dll", SetLastError = false)]
    internal static extern int ProcessTrace(ulong[] handleArray, uint handleCount, IntPtr startTime, IntPtr endTime);

    [DllImport("advapi32.dll", SetLastError = false)]
    internal static extern int CloseTrace(ulong traceHandle);
}
