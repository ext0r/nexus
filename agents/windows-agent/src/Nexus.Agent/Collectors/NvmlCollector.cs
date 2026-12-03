using System.Runtime.InteropServices;
using System.Text;

namespace Nexus.Agent.Collectors;

public sealed record NvmlGpuSample(
    string GpuName,
    double GpuUtilizationPct,
    double TemperatureC,
    int VramUsedMb,
    int VramTotalMb
);

/// <summary>
/// Direct P/Invoke wrapper for NVIDIA Management Library (nvml.dll) with graceful fallback.
/// </summary>
public sealed class NvmlCollector : IDisposable
{
    private const int NvmlSuccess = 0;
    private const uint NvmlTemperatureGpu = 0;

    [StructLayout(LayoutKind.Sequential)]
    private struct NvmlUtilization
    {
        public uint Gpu;
        public uint Memory;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct NvmlMemory
    {
        public ulong Total;
        public ulong Free;
        public ulong Used;
    }

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate int NvmlInitDelegate();

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate int NvmlShutdownDelegate();

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate int NvmlDeviceGetHandleByIndexDelegate(uint index, out IntPtr device);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate int NvmlDeviceGetNameDelegate(IntPtr device, byte[] name, uint length);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate int NvmlDeviceGetUtilizationRatesDelegate(IntPtr device, out NvmlUtilization utilization);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate int NvmlDeviceGetTemperatureDelegate(IntPtr device, uint sensorType, out uint temp);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate int NvmlDeviceGetMemoryInfoDelegate(IntPtr device, out NvmlMemory memory);

    private readonly IntPtr _libraryHandle;
    private readonly bool _initialized;
    private readonly NvmlShutdownDelegate? _shutdown;
    private readonly NvmlDeviceGetHandleByIndexDelegate? _getHandle;
    private readonly NvmlDeviceGetNameDelegate? _getName;
    private readonly NvmlDeviceGetUtilizationRatesDelegate? _getUtil;
    private readonly NvmlDeviceGetTemperatureDelegate? _getTemp;
    private readonly NvmlDeviceGetMemoryInfoDelegate? _getMem;

    public NvmlCollector()
    {
        var candidatePaths = new[]
        {
            "nvml.dll",
            Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                "NVIDIA Corporation",
                "NVSMI",
                "nvml.dll"
            )
        };

        foreach (var path in candidatePaths)
        {
            if (NativeLibrary.TryLoad(path, out _libraryHandle))
            {
                break;
            }
        }

        if (_libraryHandle == IntPtr.Zero)
        {
            return;
        }

        try
        {
            var init = GetExport<NvmlInitDelegate>("nvmlInit_v2");
            _shutdown = GetExport<NvmlShutdownDelegate>("nvmlShutdown");
            _getHandle = GetExport<NvmlDeviceGetHandleByIndexDelegate>("nvmlDeviceGetHandleByIndex_v2");
            _getName = GetExport<NvmlDeviceGetNameDelegate>("nvmlDeviceGetName");
            _getUtil = GetExport<NvmlDeviceGetUtilizationRatesDelegate>("nvmlDeviceGetUtilizationRates");
            _getTemp = GetExport<NvmlDeviceGetTemperatureDelegate>("nvmlDeviceGetTemperature");
            _getMem = GetExport<NvmlDeviceGetMemoryInfoDelegate>("nvmlDeviceGetMemoryInfo");

            if (init() == NvmlSuccess)
            {
                _initialized = true;
            }
        }
        catch
        {
            _initialized = false;
        }
    }

    private T GetExport<T>(string symbol) where T : Delegate
    {
        var ptr = NativeLibrary.GetExport(_libraryHandle, symbol);
        return Marshal.GetDelegateForFunctionPointer<T>(ptr);
    }

    public NvmlGpuSample? TrySample()
    {
        if (!_initialized || _getHandle is null || _getName is null || _getUtil is null || _getTemp is null || _getMem is null)
        {
            return null;
        }

        if (_getHandle(0, out var device) != NvmlSuccess || device == IntPtr.Zero)
        {
            return null;
        }

        var nameBytes = new byte[96];
        var gpuName = _getName(device, nameBytes, (uint)nameBytes.Length) == NvmlSuccess
            ? Encoding.ASCII.GetString(nameBytes).Split('\0')[0].Trim()
            : "NVIDIA GPU";

        if (_getUtil(device, out var util) != NvmlSuccess) return null;
        if (_getTemp(device, NvmlTemperatureGpu, out var temp) != NvmlSuccess) return null;
        if (_getMem(device, out var mem) != NvmlSuccess) return null;

        return new NvmlGpuSample(
            string.IsNullOrWhiteSpace(gpuName) ? "NVIDIA GPU" : gpuName,
            util.Gpu,
            temp,
            (int)(mem.Used / (1024UL * 1024UL)),
            (int)(mem.Total / (1024UL * 1024UL))
        );
    }

    public void Dispose()
    {
        if (_initialized)
        {
            try { _shutdown?.Invoke(); } catch { }
        }
        if (_libraryHandle != IntPtr.Zero)
        {
            NativeLibrary.Free(_libraryHandle);
        }
    }
}
