using System.IO;
using System.IO.Compression;
using System.Security.Cryptography;

namespace Nexus.Tray.Services;

/// <summary>
/// Installs what Jarvis needs on this PC, the same files and pinned hashes as scripts/install-jarvis-voice.ps1:
/// Piper 2023.11.14-2 (MIT) with the community "jarvis" voice (MIT), and openWakeWord's v0.5.1 "hey jarvis"
/// models (CC BY-NC-SA 4.0, personal use). Nothing lands in place unless its hash matches.
/// </summary>
public static class VoiceInstaller
{
    public sealed record Download(string Url, string Path, string Sha256, string? ZipCheckPath = null, string? ZipCheckSha256 = null);

    public static readonly string VoiceDir = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Nexus", "voice");

    private const string Voice = "https://huggingface.co/jgkawell/jarvis/resolve/main/en/en_GB/jarvis/medium";
    private const string Wake = "https://github.com/dscripka/openWakeWord/releases/download/v0.5.1";

    /// <summary>Path is where the file goes inside the voice folder; a zip is unpacked there instead.</summary>
    public static readonly Download[] Manifest =
    [
        new("https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip", "",
            "f3c58906402b24f3a96d92145f58acba6d86c9b5db896d207f78dc80811efcea",
            ZipCheckPath: "piper/piper.exe", ZipCheckSha256: "96f3da3811151580073e40bb4dd20eb0fb8115f5f5f76e2fb54282b3edfa5c1f"),
        new($"{Voice}/jarvis-medium.onnx", "jarvis.onnx", "3f6534bd4050931b4c7d16ef777bafa2d90eb1e7baa8af9358623ffe609506da"),
        new($"{Voice}/jarvis-medium.onnx.json", "jarvis.onnx.json", "f2c2d77f64ed6e771fc7d2defa59cd47d6bd03c3e7602c732d63ea46954f2553"),
        new($"{Wake}/melspectrogram.onnx", "wake/melspectrogram.onnx", "ba2b0e0f8b7b875369a2c89cb13360ff53bac436f2895cced9f479fa65eb176f"),
        new($"{Wake}/embedding_model.onnx", "wake/embedding_model.onnx", "70d164290c1d095d1d4ee149bc5e00543250a7316b59f31d056cff7bd3075c1f"),
        new($"{Wake}/hey_jarvis_v0.1.onnx", "wake/hey_jarvis_v0.1.onnx", "94a13cfe60075b132f6a472e7e462e8123ee70861bc3fb58434a73712ee0d2cb")
    ];

    /// <summary>The items that are missing or don't match their pinned hash.</summary>
    public static IReadOnlyList<Download> Missing(string? dir = null, IReadOnlyList<Download>? manifest = null)
    {
        dir ??= VoiceDir;
        return (manifest ?? Manifest).Where(d =>
        {
            var (path, sha) = d.ZipCheckPath is not null ? (d.ZipCheckPath, d.ZipCheckSha256!) : (d.Path, d.Sha256);
            var full = Path.Combine(dir, path);
            return !File.Exists(full) || (sha.Length > 0 && Sha(full) != sha);
        }).ToList();
    }

    /// <summary>Downloads and installs the missing items. Throws if a download fails or a hash doesn't match.</summary>
    public static async Task InstallAsync(HttpClient http, string? dir = null, IReadOnlyList<Download>? manifest = null, CancellationToken ct = default)
    {
        dir ??= VoiceDir;
        var work = Path.Combine(Path.GetTempPath(), "nexus-voice-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(work);
        try
        {
            foreach (var item in Missing(dir, manifest))
            {
                var file = Path.Combine(work, Guid.NewGuid().ToString("N"));
                using (var response = await http.GetAsync(item.Url, HttpCompletionOption.ResponseHeadersRead, ct))
                {
                    response.EnsureSuccessStatusCode();
                    await using var output = File.Create(file);
                    await response.Content.CopyToAsync(output, ct);
                }
                if (item.Sha256.Length > 0 && Sha(file) != item.Sha256)
                    throw new InvalidDataException($"{Path.GetFileName(item.Url)} did not match its pinned hash; nothing was installed from it.");

                if (item.ZipCheckPath is not null)
                {
                    var unpacked = Path.Combine(work, "unzip-" + Guid.NewGuid().ToString("N"));
                    ZipFile.ExtractToDirectory(file, unpacked); // refuses entries that point outside the folder
                    var check = Path.Combine(unpacked, item.ZipCheckPath);
                    if (!File.Exists(check) || Sha(check) != item.ZipCheckSha256)
                        throw new InvalidDataException($"{item.ZipCheckPath} in {Path.GetFileName(item.Url)} did not match its pinned hash.");
                    var top = item.ZipCheckPath.Split('/')[0];
                    var target = Path.Combine(dir, top);
                    if (Directory.Exists(target)) Directory.Delete(target, recursive: true);
                    Directory.CreateDirectory(dir);
                    Directory.Move(Path.Combine(unpacked, top), target);
                }
                else
                {
                    var target = Path.Combine(dir, item.Path);
                    Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                    File.Move(file, target, overwrite: true);
                }
            }
        }
        finally
        {
            try { Directory.Delete(work, recursive: true); } catch (IOException) { }
        }
    }

    private static string Sha(string path)
    {
        using var f = File.OpenRead(path);
        return Convert.ToHexStringLower(SHA256.HashData(f));
    }
}
