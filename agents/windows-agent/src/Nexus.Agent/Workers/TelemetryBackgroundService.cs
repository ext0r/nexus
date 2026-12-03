using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Nexus.Agent.Collectors;
using Nexus.Agent.Config;
using Nexus.Agent.Models;
using Nexus.Agent.Security;
using Nexus.Agent.Storage;
using Nexus.Agent.Transport;

namespace Nexus.Agent.Workers;

public sealed class TelemetryBackgroundService : BackgroundService
{
    private readonly AgentOptions _options;
    private readonly DpapiTokenStore _tokenStore;
    private readonly OfflineTelemetryBuffer _buffer;
    private readonly HardwareSensorCollector _sensors;
    private readonly ProcessAndNetworkCollector _processCollector;
    private readonly InventoryCollector _inventoryCollector;
    private readonly ILogger<TelemetryBackgroundService> _logger;

    public TelemetryBackgroundService(
        AgentOptions options,
        DpapiTokenStore tokenStore,
        OfflineTelemetryBuffer buffer,
        HardwareSensorCollector sensors,
        ProcessAndNetworkCollector processCollector,
        InventoryCollector inventoryCollector,
        ILogger<TelemetryBackgroundService> logger
    )
    {
        _options = options;
        _tokenStore = tokenStore;
        _buffer = buffer;
        _sensors = sensors;
        _processCollector = processCollector;
        _inventoryCollector = inventoryCollector;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var creds = _tokenStore.Load();
        if (creds is null)
        {
            _logger.LogWarning(
                "Nexus.Agent is not paired yet. Run with --pair <CODE> --server <URL> first."
            );
            return;
        }

        using var client = new NexusApiClient(creds.ServerUrl, creds.DeviceToken);
        var lastHeartbeat = DateTimeOffset.MinValue;
        var lastUpload = DateTimeOffset.MinValue;
        var lastSnapshot = DateTimeOffset.MinValue;
        var lastInventory = DateTimeOffset.MinValue;

        while (!stoppingToken.IsCancellationRequested)
        {
            var now = DateTimeOffset.UtcNow;

            try
            {
                if ((now - lastHeartbeat).TotalSeconds >= _options.HeartbeatIntervalSeconds)
                {
                    await client.SendHeartbeatAsync(_sensors.CollectHostInfo(), stoppingToken);
                    lastHeartbeat = now;
                }

                var point = _sensors.CollectMetricPoint();
                _buffer.Enqueue(point);

                if ((now - lastUpload).TotalSeconds >= _options.BatchUploadIntervalSeconds)
                {
                    await FlushBufferedMetricsAsync(client, stoppingToken);
                    lastUpload = now;
                }

                if ((now - lastSnapshot).TotalSeconds >= _options.SnapshotIntervalSeconds)
                {
                    await client.SendSnapshotAsync(_processCollector.CollectSnapshot(), stoppingToken);
                    lastSnapshot = now;
                }

                if ((now - lastInventory).TotalMinutes >= _options.InventoryIntervalMinutes)
                {
                    await client.SendInventoryAsync(_inventoryCollector.Collect(), stoppingToken);
                    lastInventory = now;
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Telemetry cycle failed; samples remain safely buffered in SQLite.");
            }

            try
            {
                await Task.Delay(TimeSpan.FromSeconds(_options.SampleIntervalSeconds), stoppingToken);
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }
    }

    private async Task FlushBufferedMetricsAsync(NexusApiClient client, CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            var batch = _buffer.PeekBatch(100);
            if (batch.Count == 0)
            {
                break;
            }
            await client.SendMetricsBatchAsync(
                new PcMetricsBatchRequest(batch.Select(b => b.Point).ToList()),
                ct
            );
            _buffer.Acknowledge(batch.Select(b => b.Id));
            if (batch.Count < 100)
            {
                break;
            }
        }
    }
}
