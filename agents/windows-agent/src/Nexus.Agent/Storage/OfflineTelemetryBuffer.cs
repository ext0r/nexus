using System.Text.Json;
using Microsoft.Data.Sqlite;
using Nexus.Agent.Models;

namespace Nexus.Agent.Storage;

/// <summary>
/// Bounded SQLite ring buffer that preserves telemetry points during temporary VPS outages.
/// </summary>
public sealed class OfflineTelemetryBuffer : IDisposable
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private readonly string _connectionString;
    private readonly int _maxRows;
    private readonly object _lock = new();

    public OfflineTelemetryBuffer(string dbPath, int maxRows = 50_000)
    {
        _maxRows = Math.Max(10, maxRows);
        var dir = Path.GetDirectoryName(dbPath);
        if (!string.IsNullOrWhiteSpace(dir))
        {
            Directory.CreateDirectory(dir);
        }
        _connectionString = new SqliteConnectionStringBuilder
        {
            DataSource = dbPath,
            Mode = SqliteOpenMode.ReadWriteCreate,
            Pooling = false
        }.ToString();

        Initialize();
    }

    private void Initialize()
    {
        lock (_lock)
        {
            using var conn = new SqliteConnection(_connectionString);
            conn.Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = """
                CREATE TABLE IF NOT EXISTS metrics_queue (
                  id INTEGER PRIMARY KEY AUTOINCREMENT,
                  recorded_at TEXT NOT NULL,
                  payload_json TEXT NOT NULL
                );
                """;
            cmd.ExecuteNonQuery();
        }
    }

    public void Enqueue(PcMetricPoint point)
    {
        var json = JsonSerializer.Serialize(point, JsonOptions);
        lock (_lock)
        {
            using var conn = new SqliteConnection(_connectionString);
            conn.Open();
            using var tx = conn.BeginTransaction();

            using (var insert = conn.CreateCommand())
            {
                insert.Transaction = tx;
                insert.CommandText = "INSERT INTO metrics_queue (recorded_at, payload_json) VALUES ($ts, $json);";
                insert.Parameters.AddWithValue("$ts", point.RecordedAt);
                insert.Parameters.AddWithValue("$json", json);
                insert.ExecuteNonQuery();
            }

            using (var trim = conn.CreateCommand())
            {
                trim.Transaction = tx;
                trim.CommandText = """
                    DELETE FROM metrics_queue
                    WHERE id NOT IN (
                      SELECT id FROM metrics_queue ORDER BY id DESC LIMIT $maxRows
                    );
                    """;
                trim.Parameters.AddWithValue("$maxRows", _maxRows);
                trim.ExecuteNonQuery();
            }

            tx.Commit();
        }
    }

    public IReadOnlyList<(long Id, PcMetricPoint Point)> PeekBatch(int limit = 100)
    {
        lock (_lock)
        {
            using var conn = new SqliteConnection(_connectionString);
            conn.Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = "SELECT id, payload_json FROM metrics_queue ORDER BY id ASC LIMIT $limit;";
            cmd.Parameters.AddWithValue("$limit", limit);

            var results = new List<(long, PcMetricPoint)>();
            using var reader = cmd.ExecuteReader();
            while (reader.Read())
            {
                var id = reader.GetInt64(0);
                var json = reader.GetString(1);
                var point = JsonSerializer.Deserialize<PcMetricPoint>(json, JsonOptions);
                if (point is not null)
                {
                    results.Add((id, point));
                }
            }
            return results;
        }
    }

    public void Acknowledge(IEnumerable<long> ids)
    {
        var idList = ids.ToList();
        if (idList.Count == 0) return;

        lock (_lock)
        {
            using var conn = new SqliteConnection(_connectionString);
            conn.Open();
            using var tx = conn.BeginTransaction();
            using var cmd = conn.CreateCommand();
            cmd.Transaction = tx;
            var placeholders = string.Join(",", idList.Select((_, i) => $"$p{i}"));
            cmd.CommandText = $"DELETE FROM metrics_queue WHERE id IN ({placeholders});";
            for (var i = 0; i < idList.Count; i++)
            {
                cmd.Parameters.AddWithValue($"$p{i}", idList[i]);
            }
            cmd.ExecuteNonQuery();
            tx.Commit();
        }
    }

    public long Count()
    {
        lock (_lock)
        {
            using var conn = new SqliteConnection(_connectionString);
            conn.Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = "SELECT COUNT(*) FROM metrics_queue;";
            return Convert.ToInt64(cmd.ExecuteScalar());
        }
    }

    public void Dispose()
    {
        SqliteConnection.ClearAllPools();
    }
}
