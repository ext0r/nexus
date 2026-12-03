using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Nexus.Agent.Models;
using Nexus.Agent.Security;
using Nexus.Agent.Storage;
using Xunit;

namespace Nexus.Agent.Tests;

public sealed class AgentUnitTests
{
    [Fact]
    public void OfflineTelemetryBuffer_EnqueuesPeeksAcknowledgesAndCapsRows()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), "nexus-agent-test-" + Guid.NewGuid().ToString("N"));
        var dbPath = Path.Combine(tempDir, "buffer.sqlite");
        try
        {
            using var buffer = new OfflineTelemetryBuffer(dbPath, maxRows: 10);
            for (var i = 0; i < 15; i++)
            {
                buffer.Enqueue(new PcMetricPoint(
                    DateTimeOffset.UtcNow.AddSeconds(i).ToString("O"),
                    10 + i,
                    45.0,
                    20.0,
                    40.0,
                    1024,
                    12288,
                    8192,
                    32768,
                    50.0,
                    100.0,
                    50.0,
                    25.0,
                    80.0,
                    1000 + i
                ));
            }

            Assert.Equal(10, buffer.Count());
            var batch = buffer.PeekBatch(4);
            Assert.Equal(4, batch.Count);
            Assert.Equal(15.0, batch[0].Point.CpuPct);

            buffer.Acknowledge(batch.Select(b => b.Id));
            Assert.Equal(6, buffer.Count());
        }
        finally
        {
            if (Directory.Exists(tempDir))
            {
                Directory.Delete(tempDir, recursive: true);
            }
        }
    }

    [Fact]
    public void DpapiTokenStore_EncryptsCredentialsAndRoundTrips()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), "nexus-dpapi-test-" + Guid.NewGuid().ToString("N"));
        var credPath = Path.Combine(tempDir, "creds.dpapi");
        try
        {
            var store = new DpapiTokenStore(credPath, DataProtectionScope.CurrentUser);
            Assert.False(store.Exists);

            var secretToken = "nx_dev_test_secret_token_value";
            store.Save(new StoredAgentCredentials("https://nexus.3-141-103-132.sslip.io", secretToken));
            Assert.True(store.Exists);

            var rawBytes = File.ReadAllBytes(credPath);
            var rawText = Encoding.UTF8.GetString(rawBytes);
            Assert.DoesNotContain(secretToken, rawText);

            var loaded = store.Load();
            Assert.NotNull(loaded);
            Assert.Equal(secretToken, loaded!.DeviceToken);
            Assert.Equal("https://nexus.3-141-103-132.sslip.io", loaded.ServerUrl);
        }
        finally
        {
            if (Directory.Exists(tempDir))
            {
                Directory.Delete(tempDir, recursive: true);
            }
        }
    }

    [Fact]
    public void TelemetryContracts_SerializeCamelCaseMatchingApiSchema()
    {
        var payload = new PcMetricsBatchRequest([
            new PcMetricPoint(
                "2026-12-02T22:00:00Z",
                12.5,
                55.0,
                18.0,
                42.0,
                2048,
                12288,
                12000,
                32768,
                55.2,
                120.0,
                60.0,
                10.0,
                50.0,
                3600
            )
        ]);
        var json = JsonSerializer.Serialize(payload, new JsonSerializerOptions(JsonSerializerDefaults.Web));
        Assert.Contains("\"samples\":", json);
        Assert.Contains("\"cpuTempC\":55", json);
        Assert.Contains("\"gpuVramTotalMb\":12288", json);
    }
}
