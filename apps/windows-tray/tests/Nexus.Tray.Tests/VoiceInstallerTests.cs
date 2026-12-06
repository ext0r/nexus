using System.IO;
using System.IO.Compression;
using System.Net;
using System.Security.Cryptography;
using Nexus.Tray.Services;
using Xunit;

namespace Nexus.Tray.Tests;

public class VoiceInstallerTests
{
    private sealed class FakeServer(Dictionary<string, byte[]> files) : HttpMessageHandler
    {
        public int Requests { get; private set; }
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Requests++;
            return Task.FromResult(files.TryGetValue(request.RequestUri!.ToString(), out var body)
                ? new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(body) }
                : new HttpResponseMessage(HttpStatusCode.NotFound));
        }
    }

    private static string Sha(byte[] b) => Convert.ToHexStringLower(SHA256.HashData(b));

    private static byte[] Zip(string entry, byte[] content)
    {
        using var ms = new MemoryStream();
        using (var zip = new ZipArchive(ms, ZipArchiveMode.Create, leaveOpen: true))
        {
            using var s = zip.CreateEntry(entry).Open();
            s.Write(content);
        }
        return ms.ToArray();
    }

    [Fact]
    public async Task Installs_whats_missing_and_then_nothing_is_missing()
    {
        var dir = Path.Combine(Path.GetTempPath(), "nexus-voice-test-" + Guid.NewGuid().ToString("N"));
        var exe = "fake piper"u8.ToArray();
        var zip = Zip("piper/piper.exe", exe);
        var model = "fake model"u8.ToArray();
        var manifest = new[]
        {
            new VoiceInstaller.Download("https://x.test/piper.zip", "", Sha(zip), "piper/piper.exe", Sha(exe)),
            new VoiceInstaller.Download("https://x.test/m.onnx", "wake/m.onnx", Sha(model))
        };
        var server = new FakeServer(new() { ["https://x.test/piper.zip"] = zip, ["https://x.test/m.onnx"] = model });
        try
        {
            Assert.Equal(2, VoiceInstaller.Missing(dir, manifest).Count);
            await VoiceInstaller.InstallAsync(new HttpClient(server), dir, manifest);

            Assert.Empty(VoiceInstaller.Missing(dir, manifest));
            Assert.Equal(exe, File.ReadAllBytes(Path.Combine(dir, "piper", "piper.exe")));
            Assert.Equal(model, File.ReadAllBytes(Path.Combine(dir, "wake", "m.onnx")));

            var before = server.Requests;
            await VoiceInstaller.InstallAsync(new HttpClient(server), dir, manifest); // second start: nothing to download
            Assert.Equal(before, server.Requests);
        }
        finally { if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true); }
    }

    [Fact]
    public async Task Refuses_a_download_that_doesnt_match_its_hash()
    {
        var dir = Path.Combine(Path.GetTempPath(), "nexus-voice-test-" + Guid.NewGuid().ToString("N"));
        var manifest = new[] { new VoiceInstaller.Download("https://x.test/m.onnx", "wake/m.onnx", new string('0', 64)) };
        var server = new FakeServer(new() { ["https://x.test/m.onnx"] = "tampered"u8.ToArray() });
        try
        {
            await Assert.ThrowsAsync<InvalidDataException>(() => VoiceInstaller.InstallAsync(new HttpClient(server), dir, manifest));
            Assert.False(File.Exists(Path.Combine(dir, "wake", "m.onnx")));
        }
        finally { if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true); }
    }

    [Fact]
    public void Pinned_hashes_match_the_files_installed_on_this_pc()
    {
        if (!Directory.Exists(VoiceInstaller.VoiceDir)) return; // a machine without the voice: nothing to compare
        Assert.Empty(VoiceInstaller.Missing());
    }
}
