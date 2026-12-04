using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Nexus.Agent.Security;

public sealed record StoredAgentCredentials(string ServerUrl, string DeviceToken);

/// <summary>
/// Persists the Nexus VPS URL and device token encrypted using Windows DPAPI.
/// </summary>
public sealed class DpapiTokenStore
{
    private readonly string _filePath;
    private readonly DataProtectionScope _scope;

    public DpapiTokenStore(string filePath, DataProtectionScope? scope = null)
    {
        _filePath = filePath;
        // machine scope: pairing runs in an admin shell, the service runs as SYSTEM, and both must read the token;
        // the folder ACL (install-service.ps1) limits the file to SYSTEM and Administrators
        _scope = scope ?? DataProtectionScope.LocalMachine;
    }

    public bool Exists => File.Exists(_filePath);

    public void Save(StoredAgentCredentials credentials)
    {
        var dir = Path.GetDirectoryName(_filePath);
        if (!string.IsNullOrWhiteSpace(dir))
        {
            Directory.CreateDirectory(dir);
        }

        var json = JsonSerializer.Serialize(credentials);
        var plainBytes = Encoding.UTF8.GetBytes(json);
        var protectedBytes = ProtectedData.Protect(plainBytes, optionalEntropy: null, _scope);
        File.WriteAllBytes(_filePath, protectedBytes);
    }

    public StoredAgentCredentials? Load()
    {
        if (!File.Exists(_filePath))
        {
            return null;
        }

        var protectedBytes = File.ReadAllBytes(_filePath);
        var plainBytes = ProtectedData.Unprotect(protectedBytes, optionalEntropy: null, _scope);
        var json = Encoding.UTF8.GetString(plainBytes);
        return JsonSerializer.Deserialize<StoredAgentCredentials>(json);
    }
}
