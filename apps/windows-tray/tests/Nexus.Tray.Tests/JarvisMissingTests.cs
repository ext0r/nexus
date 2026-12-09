using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Text;
using System.Windows;
using System.Windows.Threading;
using Nexus.Tray.Services;
using Xunit;

namespace Nexus.Tray.Tests;

/// <summary>
/// A server without Jarvis (production before the Jarvis deploy) answers 404 on /api/v1/jarvis/*. Ask must say so once
/// and answer with the classic assistant instead of showing an error. The window is built, never shown; HTTP is faked.
/// </summary>
[Trait("Category", "Render")]
public class JarvisMissingTests
{
    private sealed class NoJarvisServer : HttpMessageHandler
    {
        public readonly List<string> Calls = [];
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var path = request.RequestUri!.AbsolutePath;
            Calls.Add(request.Method + " " + path);
            string body;
            var status = HttpStatusCode.OK;
            if (path == "/api/v1/auth/login")
                body = """{"requires2fa":false,"accessToken":"a","refreshToken":"r","expiresInSeconds":900,"deviceId":"d","sessionId":"s","user":{"id":"u","username":"o","displayName":"Owner","totpEnabled":true}}""";
            else if (path == "/api/v1/ai/chat")
                body = """{"reply":"Classic answer.","actions":[],"model":"classic-model"}""";
            else
            {
                status = HttpStatusCode.NotFound;
                body = """{"error":{"code":"NOT_FOUND","message":"Route not found"}}""";
            }
            return Task.FromResult(new HttpResponseMessage(status) { Content = new StringContent(body, Encoding.UTF8, "application/json") });
        }
    }

    [Fact]
    public void AskFallsBackToTheClassicAssistantOnce()
    {
        WpfThread.Run(() => { Run(); });
    }

    private static void Wait(Task t)
    {
        var frame = new DispatcherFrame();
        t.ContinueWith(_ => frame.Continue = false, TaskScheduler.Default);
        Dispatcher.PushFrame(frame);
        t.GetAwaiter().GetResult();
    }

    private static void Run()
    {

        var server = new NoJarvisServer();
        var api = new NexusApiClient(new Uri("http://127.0.0.1:9/"), server); // loopback name only: the handler answers
        Wait(api.SignInAsync("o", "p"));
        var window = new MainWindow(); // built, never shown
        var flags = BindingFlags.Instance | BindingFlags.NonPublic;
        typeof(MainWindow).GetField("_api", flags)!.SetValue(window, api);
        typeof(MainWindow).GetField("_askClassic", flags)!.SetValue(window, false); // the owner chose Jarvis
        var send = typeof(MainWindow).GetMethod("SendChatAsync", flags)!;

        Wait((Task)send.Invoke(window, ["hello"])!);
        Wait((Task)send.Invoke(window, ["and again"])!);

        Assert.True((bool)typeof(MainWindow).GetField("_jarvisMissing", flags)!.GetValue(window)!);
        Assert.False((bool)typeof(MainWindow).GetField("_askClassic", flags)!.GetValue(window)!); // the saved choice is kept
        var bubbles = ((System.Collections.IEnumerable)typeof(MainWindow).GetField("_bubbles", flags)!.GetValue(window)!).Cast<object>()
            .Select(b => (string)b.GetType().GetField("Item2")!.GetValue(b)!).ToList();
        Assert.Equal(["Jarvis isn't available on this server yet, so Ask uses the classic assistant.", "hello", "Classic answer.", "and again", "Classic answer."], bubbles);
        Assert.Equal(1, server.Calls.Count(c => c == "POST /api/v1/jarvis/chat")); // asked once, then remembered
        Assert.Equal(2, server.Calls.Count(c => c == "POST /api/v1/ai/chat"));
    }
}
