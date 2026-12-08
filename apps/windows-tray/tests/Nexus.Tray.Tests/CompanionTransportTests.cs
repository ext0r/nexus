using System.IO;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Nexus.Tray.Services;
using Xunit;

namespace Nexus.Tray.Tests;

public sealed class CompanionTransportTests : IDisposable
{
    private readonly string _dir = Directory.CreateTempSubdirectory("nexus-companion-key-").FullName;
    private string KeyPath => Path.Combine(_dir, "companion-key.bin");

    public void Dispose() => Directory.Delete(_dir, recursive: true);

    // a throwaway key used only by this test and the server's test vector (apps/api .../machine-key-vector.json)
    private const string VectorPkcs8 = "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgy9meOAfC8G/kfIuUmAidmwPOmNpKjCR/Q1YPXGQ2VZ+hRANCAARz6YNXBuNLI7Tc+fnVTJnmsZvRcs4JvGHX3YAMuKBTvC8qlyBADNfKv1RLMQLgh9iozqRxIFkyf3GoXrKek6at";
    private const string VectorSpki = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEc+mDVwbjSyO03Pn51UyZ5rGb0XLOCbxh192ADLigU7wvKpcgQAzXyr9USzEC4IfYqM6kcSBZMn9xqF6ynpOmrQ==";

    private static bool Verifies(string spki, string message, byte[] signature)
    {
        using var pub = ECDsa.Create();
        pub.ImportSubjectPublicKeyInfo(Convert.FromBase64String(spki), out _);
        return pub.VerifyData(Encoding.UTF8.GetBytes(message), signature, HashAlgorithmName.SHA256);
    }

    [Fact]
    public void The_machine_key_is_kept_with_DPAPI_and_signs_P1363()
    {
        string spki;
        using (var created = CompanionMachineKey.Create(KeyPath)) spki = created.PublicKeySpki;
        Assert.DoesNotContain("PRIVATE", File.ReadAllText(KeyPath)); // not PEM, not plain PKCS#8
        using var loaded = CompanionMachineKey.Load(KeyPath)!;
        Assert.Equal(spki, loaded.PublicKeySpki);
        var sig = loaded.Sign("hello");
        Assert.Equal(64, sig.Length); // r||s, what the server verifies
        Assert.True(Verifies(spki, "hello", sig));
        Assert.False(Verifies(spki, "hellO", sig));
    }

    [Fact]
    public void An_unreadable_key_means_enroll_again()
    {
        using (CompanionMachineKey.Create(KeyPath)) { }
        var bytes = File.ReadAllBytes(KeyPath);
        bytes[^5] ^= 0xFF;
        File.WriteAllBytes(KeyPath, bytes);
        Assert.Null(CompanionMachineKey.Load(KeyPath));
        Assert.Null(CompanionMachineKey.Load(Path.Combine(_dir, "none.bin")));
    }

    [Fact]
    public void The_canonical_messages_match_the_server()
    {
        // the same literals are asserted by the server's machine-key test
        Assert.Equal(
            "NEXUS-COMPANION-REQ-v1\n1765200000000\nPOST\n/api/v1/jarvis/companion/commands/0b0c6a4e-3a0f-4d55-9a57-2f5e2b4f9d11/ack\n"
            + Convert.ToHexString(SHA256.HashData("{\"attempt\":1}"u8.ToArray())).ToLowerInvariant(),
            CompanionMachineKey.RequestMessage("1765200000000", "post", "/api/v1/jarvis/companion/commands/0b0c6a4e-3a0f-4d55-9a57-2f5e2b4f9d11/ack", "{\"attempt\":1}"u8.ToArray()));
        Assert.Equal("NEXUS-COMPANION-WS-v1\nrow-1\nnonce-1", CompanionMachineKey.WsProofMessage("row-1", "nonce-1"));
    }

    /// <summary>
    /// Signed here, verified by Node in the server suite. With NEXUS_WRITE_VECTOR set to a path it writes the vector
    /// (that is how the server's fixture was made); without it, it checks that the key and message still produce
    /// signatures the server's fixture public key accepts.
    /// </summary>
    [Fact]
    public void Cross_language_vector()
    {
        using var key = CompanionMachineKey.FromPkcs8(Convert.FromBase64String(VectorPkcs8));
        Assert.Equal(VectorSpki, key.PublicKeySpki);
        var body = "{\"attempt\":1}"u8.ToArray();
        var request = CompanionMachineKey.RequestMessage("1765200000000", "POST", "/api/v1/jarvis/companion/commands/0b0c6a4e-3a0f-4d55-9a57-2f5e2b4f9d11/ack", body);
        var proof = CompanionMachineKey.WsProofMessage("0b0c6a4e-3a0f-4d55-9a57-2f5e2b4f9d11", "n0nce");
        var requestSig = Convert.ToBase64String(key.Sign(request));
        var proofSig = Convert.ToBase64String(key.Sign(proof));
        Assert.True(Verifies(VectorSpki, request, Convert.FromBase64String(requestSig)));
        if (Environment.GetEnvironmentVariable("NEXUS_WRITE_VECTOR") is { Length: > 0 } path)
            File.WriteAllText(path, JsonSerializer.Serialize(new { publicKey = VectorSpki, body = Encoding.UTF8.GetString(body), request, requestSignature = requestSig, proof, proofSignature = proofSig }));
    }

    private sealed class Capture : HttpMessageHandler
    {
        public HttpRequestMessage? Request;
        public byte[] Body = [];
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Request = request;
            Body = request.Content is null ? [] : await request.Content.ReadAsByteArrayAsync(ct);
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("{\"state\":\"acknowledged\",\"cancelled\":0}", Encoding.UTF8, "application/json") };
        }
    }

    [Fact]
    public async Task Every_https_call_is_signed_over_the_exact_bytes_sent()
    {
        using var key = CompanionMachineKey.Create(KeyPath);
        var capture = new Capture();
        using var client = new CompanionClient(new Uri("https://nexus.example.com"), "nx_dev_x", "pc-1", key, capture);
        await client.AckAsync("0b0c6a4e-3a0f-4d55-9a57-2f5e2b4f9d11", 2, default);
        var r = capture.Request!;
        var ts = r.Headers.GetValues("X-Nexus-Timestamp").Single();
        var sig = Convert.FromBase64String(r.Headers.GetValues("X-Nexus-Signature").Single());
        Assert.Equal("{\"attempt\":2}", Encoding.UTF8.GetString(capture.Body));
        Assert.True(Verifies(key.PublicKeySpki, CompanionMachineKey.RequestMessage(ts, "POST", r.RequestUri!.PathAndQuery, capture.Body), sig));
        Assert.InRange(long.Parse(ts), DateTimeOffset.UtcNow.AddMinutes(-1).ToUnixTimeMilliseconds(), DateTimeOffset.UtcNow.AddMinutes(1).ToUnixTimeMilliseconds());
        Assert.Equal("pc-1", r.Headers.GetValues("X-Nexus-Device-Id").Single());

        await client.EmergencyStopAsync(default);
        Assert.EndsWith("/api/v1/jarvis/companion/stop", capture.Request!.RequestUri!.AbsolutePath);
        Assert.True(Verifies(key.PublicKeySpki, CompanionMachineKey.RequestMessage(capture.Request.Headers.GetValues("X-Nexus-Timestamp").Single(), "POST", "/api/v1/jarvis/companion/stop", capture.Body),
            Convert.FromBase64String(capture.Request.Headers.GetValues("X-Nexus-Signature").Single())));
    }

    [Fact]
    public void The_socket_is_wss_except_on_loopback()
    {
        Assert.Equal("wss://nexus.example.com/api/v1/jarvis/companion/ws", CompanionSocket.SocketUri(new Uri("https://nexus.example.com/")).ToString());
        Assert.Equal("ws://127.0.0.1:53001/api/v1/jarvis/companion/ws", CompanionSocket.SocketUri(new Uri("http://127.0.0.1:53001/")).ToString());
        Assert.Throws<ArgumentException>(() => CompanionSocket.SocketUri(new Uri("http://nexus.example.com/")));
    }

    [Fact]
    public void Reconnect_backoff_has_jitter_within_bounds()
    {
        var seen = Enumerable.Range(0, 200).Select(_ => CompanionConnection.Jitter(TimeSpan.FromSeconds(10)).TotalSeconds).ToList();
        Assert.All(seen, s => Assert.InRange(s, 7, 13));
        Assert.True(seen.Distinct().Count() > 50);
    }
}
