using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Nexus.Agent.Models;

namespace Nexus.Agent.Transport;

public sealed class NexusApiClient : IDisposable
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private readonly HttpClient _http;

    public NexusApiClient(string baseUrl, string? deviceToken = null)
    {
        _http = new HttpClient
        {
            BaseAddress = new Uri(baseUrl.TrimEnd('/') + "/"),
            Timeout = TimeSpan.FromSeconds(15)
        };
        if (!string.IsNullOrWhiteSpace(deviceToken))
        {
            _http.DefaultRequestHeaders.Authorization =
                new AuthenticationHeaderValue("Bearer", deviceToken);
        }
    }

    public async Task<string> CompletePairingAsync(
        string pairingCode,
        string deviceName,
        CancellationToken ct = default
    )
    {
        var req = new PairCompleteRequest(pairingCode, deviceName, Environment.MachineName);
        using var res = await _http.PostAsJsonAsync("api/v1/devices/pair/complete", req, JsonOptions, ct);
        res.EnsureSuccessStatusCode();
        var body = await res.Content.ReadFromJsonAsync<PairCompleteResponse>(JsonOptions, ct);
        if (body is null || string.IsNullOrWhiteSpace(body.DeviceToken))
        {
            throw new InvalidOperationException("Server did not return a valid device token.");
        }
        return body.DeviceToken;
    }

    public async Task SendHeartbeatAsync(PcHeartbeatRequest payload, CancellationToken ct = default)
    {
        using var res = await _http.PostAsJsonAsync("api/v1/ingest/pc/heartbeat", payload, JsonOptions, ct);
        res.EnsureSuccessStatusCode();
    }

    public async Task SendMetricsBatchAsync(PcMetricsBatchRequest payload, CancellationToken ct = default)
    {
        using var res = await _http.PostAsJsonAsync("api/v1/ingest/pc/metrics/batch", payload, JsonOptions, ct);
        res.EnsureSuccessStatusCode();
    }

    public async Task SendSnapshotAsync(PcLiveSnapshotRequest payload, CancellationToken ct = default)
    {
        using var res = await _http.PostAsJsonAsync("api/v1/ingest/pc/snapshot", payload, JsonOptions, ct);
        res.EnsureSuccessStatusCode();
    }

    public async Task SendInventoryAsync(PcInventoryRequest payload, CancellationToken ct = default)
    {
        using var res = await _http.PostAsJsonAsync("api/v1/ingest/pc/inventory", payload, JsonOptions, ct);
        res.EnsureSuccessStatusCode();
    }

    public void Dispose() => _http.Dispose();
}
