using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Nexus.Tray.Services;

public sealed record SavedSession(string ServerUrl, string RefreshToken, string DisplayName);

/// <summary>
/// Keeps the server URL and refresh token on disk encrypted with DPAPI for the current Windows user,
/// so only this account on this machine can read it. The access token is never written.
/// </summary>
public sealed class SessionStore(string filePath)
{
    // binds the ciphertext to this app, so another DPAPI consumer cannot decrypt it by accident
    private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("Nexus.Tray.Session.v1");

    public static string DefaultPath =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Nexus", "tray-session.bin");

    public void Save(SavedSession session)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(filePath)!);
        var plain = JsonSerializer.SerializeToUtf8Bytes(session);
        var sealedBytes = ProtectedData.Protect(plain, Entropy, DataProtectionScope.CurrentUser);
        var temp = filePath + ".tmp";
        File.WriteAllBytes(temp, sealedBytes);
        File.Move(temp, filePath, overwrite: true); // a crash mid-write never leaves a half-written session
    }

    public SavedSession? Load()
    {
        if (!File.Exists(filePath)) return null;
        try
        {
            var plain = ProtectedData.Unprotect(File.ReadAllBytes(filePath), Entropy, DataProtectionScope.CurrentUser);
            return JsonSerializer.Deserialize<SavedSession>(plain);
        }
        catch (Exception ex) when (ex is CryptographicException or JsonException)
        {
            Clear(); // unreadable (other user, corrupted): start signed out rather than crash
            return null;
        }
    }

    public void Clear()
    {
        if (File.Exists(filePath)) File.Delete(filePath);
    }
}
