using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Nexus.Agent.Collectors;
using Nexus.Agent.Config;
using Nexus.Agent.Models;
using Nexus.Agent.Security;
using Nexus.Agent.Storage;
using Nexus.Agent.Transport;
using Nexus.Agent.Workers;

var options = new AgentOptions();
var tokenStore = new DpapiTokenStore(Path.Combine(options.DataDirectory, "credentials.dpapi"));

if (args.Contains("--probe", StringComparer.OrdinalIgnoreCase))
{
    using var sensors = new HardwareSensorCollector();
    var processCollector = new ProcessAndNetworkCollector();
    var host = sensors.CollectHostInfo();
    // Warm up delta CPU and network counters briefly before capturing the sample.
    _ = sensors.CollectMetricPoint();
    _ = processCollector.CollectSnapshot();
    await Task.Delay(500);
    var metrics = sensors.CollectMetricPoint();
    var snapshot = processCollector.CollectSnapshot();

    var summary = new ProbeSummary(
        host,
        metrics,
        snapshot.Processes.Count,
        snapshot.NetworkConnections.Count,
        snapshot.DisksHealth,
        snapshot.Processes.Take(5).ToList()
    );
    Console.WriteLine(JsonSerializer.Serialize(summary, new JsonSerializerOptions(JsonSerializerDefaults.Web)
    {
        WriteIndented = true
    }));
    return;
}

var pairIndex = Array.FindIndex(args, a => a.Equals("--pair", StringComparison.OrdinalIgnoreCase));
if (pairIndex >= 0)
{
    if (pairIndex + 1 >= args.Length)
    {
        Console.Error.WriteLine("Usage: Nexus.Agent --pair <PAIRING_CODE> [--server <URL>]");
        Environment.ExitCode = 1;
        return;
    }

    var pairingCode = args[pairIndex + 1];
    var serverIndex = Array.FindIndex(args, a => a.Equals("--server", StringComparison.OrdinalIgnoreCase));
    var serverUrl = (serverIndex >= 0 && serverIndex + 1 < args.Length)
        ? args[serverIndex + 1]
        : options.ServerUrl;

    using var api = new NexusApiClient(serverUrl);
    var deviceToken = await api.CompletePairingAsync(pairingCode, Environment.MachineName);
    tokenStore.Save(new StoredAgentCredentials(serverUrl, deviceToken));
    Console.WriteLine($"Paired successfully with {serverUrl}. Credentials encrypted via Windows DPAPI.");
    return;
}

var builder = Host.CreateApplicationBuilder(args);
builder.Services.AddWindowsService(svc =>
{
    svc.ServiceName = "NexusAgent";
});

builder.Services.AddSingleton(options);
builder.Services.AddSingleton(tokenStore);
builder.Services.AddSingleton(_ => new OfflineTelemetryBuffer(
    Path.Combine(options.DataDirectory, "telemetry.sqlite"),
    options.MaxBufferedSamples
));
builder.Services.AddSingleton<HardwareSensorCollector>();
builder.Services.AddSingleton<ProcessAndNetworkCollector>();
builder.Services.AddSingleton<InventoryCollector>();
builder.Services.AddHostedService<TelemetryBackgroundService>();

var hostApp = builder.Build();
await hostApp.RunAsync();
