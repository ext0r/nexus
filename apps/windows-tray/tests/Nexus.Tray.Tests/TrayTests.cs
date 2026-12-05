using System.IO;
using System.Net;
using System.Text;
using Nexus.Tray.Models;
using Nexus.Tray.Services;
using Xunit;

namespace Nexus.Tray.Tests;

public class MailHelperTests
{
    [Fact]
    public void Every_lucide_icon_parses_inside_a_24_unit_box()
    {
        foreach (var (name, data) in LucidePaths.All)
        {
            var g = System.Windows.Media.Geometry.Parse(data);
            Assert.False(g.IsEmpty(), name);
            Assert.True(g.Bounds.Right <= 24.5 && g.Bounds.Bottom <= 24.5 && g.Bounds.Left >= -0.5 && g.Bounds.Top >= -0.5, name + " " + g.Bounds);
        }
    }

    [Fact]
    public void Snippets_lose_leftover_css_but_keep_words()
    {
        Assert.Equal("Hello\n\nBye", MainWindow.CleanBody("Hello\nspan.a:hover,\nspan.a:active,\nspan.b{color:red}\n\nBye"));
        Assert.Equal("Your order shipped", MainWindow.SnippetText("Your order shipped"));
        Assert.Equal("(no preview)", MainWindow.SnippetText("td.device-width{width:25%;} td.content-width{width: 50%;min-width: 300px;} .Rea"));
        Assert.Equal("Hi there", MainWindow.SnippetText(".x{color:red} Hi there"));
        Assert.Equal("Keep track data", MainWindow.SnippetText("Keep track data <!--[if !mso]><!-- x"));
    }

    [Fact]
    public void Threads_group_by_local_day()
    {
        var today = DateTime.Today;
        string At(DateTime local) => local.ToUniversalTime().ToString("o");
        Assert.Equal("Today", MainWindow.DayGroup(At(today.AddHours(9)), today));
        Assert.Equal("Yesterday", MainWindow.DayGroup(At(today.AddDays(-1).AddHours(9)), today));
        Assert.Equal("This week", MainWindow.DayGroup(At(today.AddDays(-3).AddHours(9)), today));
        Assert.Equal("Earlier", MainWindow.DayGroup(At(today.AddDays(-30)), today));
        Assert.Equal("Earlier", MainWindow.DayGroup("not a date", today));
    }

    [Fact]
    public void Mail_html_runs_without_scripts_and_links_leave_safely()
    {
        var doc = MailRenderer.Document("<p>hi</p>");
        Assert.Contains("script-src 'none'", doc);
        Assert.Contains("<p>hi</p>", doc);
        Assert.True(MailRenderer.IsSafeExternal("https://usps.com/track"));
        Assert.True(MailRenderer.IsSafeExternal("mailto:a@b.com"));
        Assert.False(MailRenderer.IsSafeExternal("file:///C:/Windows/system32/cmd.exe"));
        Assert.False(MailRenderer.IsSafeExternal("javascript:alert(1)"));
        Assert.False(MailRenderer.IsSafeExternal("ms-settings:"));
    }

    [Fact]
    public void Sender_name_and_address_from_a_from_header()
    {
        Assert.Equal("Stripe", MainWindow.DisplayName("\"Stripe\" <receipts@stripe.com>"));
        Assert.Equal("receipts@stripe.com", MainWindow.Address("\"Stripe\" <receipts@stripe.com>"));
        Assert.Equal("a@b.com", MainWindow.DisplayName("a@b.com"));
        Assert.Equal("a@b.com", MainWindow.Address("a@b.com"));
        Assert.Null(MainWindow.Address("Mail Delivery System"));
    }

    [Fact]
    public void Reply_subject_and_address_lists()
    {
        Assert.Equal("Re: Hi", MainWindow.ReplySubject("Hi"));
        Assert.Equal("RE: Hi", MainWindow.ReplySubject("RE: Hi"));
        Assert.Equal(["a@b.com", "c@d.com"], MainWindow.SplitAddresses(" a@b.com; <c@d.com>,"));
        Assert.Equal(("Failed sign-in", Tone.Warn), MainWindow.SecurityLabel("login_failed"));
        Assert.Equal("Hi\n\nBye", MainWindow.CleanBody("Hi\n͏ ‌ \n\n\n​\nBye\n"));
    }

    [Fact]
    public void Mail_by_day_counts_unread_and_read_over_five_days()
    {
        var today = DateTime.Today;
        string At(int daysAgo) => today.AddDays(-daysAgo).AddHours(12).ToUniversalTime().ToString("o");
        EmailThreadSummary T(int daysAgo, int unread) => new("x", "s", "", [], At(daysAgo), unread, false, "primary");
        var days = MainWindow.MailByDay([T(0, 1), T(0, 0), T(0, 2), T(4, 0), T(5, 1)], today);
        Assert.Equal(5, days.Count);
        Assert.Equal((2, 1), (days[4].Value, days[4].Read)); // today
        Assert.Equal((0, 1), (days[0].Value, days[0].Read)); // four days ago; five days ago is left out
    }
}

public class TrackingTests
{
    private static PackageSummary Pkg(string id, string status) =>
        new(id, "1Z999", "UPS", null, status, null, null, null, false, null);

    [Fact]
    public void Package_detail_reads_numeric_event_ids()
    {
        const string body = """{"package":{"id":"p1","trackingNumber":"9400","carrierName":"USPS","customLabel":null,"status":"in_transit","estimatedDeliveryAt":null,"deliveredAt":null,"trackingUrl":null,"isArchived":false,"lastCheckedAt":null},"events":[{"id":42,"occurredAt":"2026-12-04T17:00:00.000Z","status":"in_transit","description":"Arrived at facility","location":"DALLAS, TX"}]}""";
        var detail = System.Text.Json.JsonSerializer.Deserialize<PackageDetail>(body, new System.Text.Json.JsonSerializerOptions(System.Text.Json.JsonSerializerDefaults.Web))!;
        Assert.Equal(42, detail.Events[0].Id);
    }

    [Fact]
    public void Thread_detail_reads_the_server_shape()
    {
        const string body = """{"thread":{"id":"t1","accountId":"a1","subject":"Hi","snippet":"s","participants":["a@x.com"],"lastMessageAt":"2026-12-04T17:00:00.000Z","unreadCount":1,"isStarred":false,"isArchived":false,"category":"primary","messageCount":1},"messages":[{"id":"m1","accountId":"a1","threadId":"t1","fromAddr":"a@x.com","toAddrs":["me@x.com"],"ccAddrs":[],"subject":"Hi","bodyText":"hello","bodyHtmlSanitized":null,"receivedAt":"2026-12-04T17:00:00.000Z","isRead":false,"isStarred":false,"hasAttachments":true,"attachments":[{"id":"f1","filename":"a.pdf","mimeType":"application/pdf","sizeBytes":2048}]}]}""";
        var d = System.Text.Json.JsonSerializer.Deserialize<EmailThreadDetail>(body, new System.Text.Json.JsonSerializerOptions(System.Text.Json.JsonSerializerDefaults.Web))!;
        Assert.Equal(2048, d.Messages[0].Attachments[0].SizeBytes);
    }

    [Fact]
    public void Green_only_for_delivered()
    {
        Assert.Equal(Tone.Ok, Tracking.PackageState("delivered").Tone);
        Assert.Equal(Tone.Active, Tracking.PackageState("in_transit").Tone);
        Assert.Equal(Tone.Bad, Tracking.PackageState("exception").Tone);
        Assert.Equal(Tone.Off, Tracking.PackageState("something_new").Tone);
    }

    [Fact]
    public void First_poll_never_notifies_then_status_changes_do()
    {
        Assert.Empty(Tracking.PackageChanges(null, [Pkg("a", "delivered")]));

        var before = new Dictionary<string, string> { ["a"] = "in_transit", ["b"] = "delivered" };
        var changes = Tracking.PackageChanges(before, [Pkg("a", "out_for_delivery"), Pkg("b", "delivered"), Pkg("c", "in_transit")]);
        Assert.Equal(["a"], changes.Select(p => p.Id));
    }

    [Fact]
    public void New_unread_threads_are_detected_once()
    {
        EmailThreadSummary T(string id, int unread) => new(id, "s", "", [], "", unread, false, "primary");
        Assert.Empty(Tracking.NewUnread(null, [T("x", 1)]));
        var fresh = Tracking.NewUnread(new HashSet<string> { "x" }, [T("x", 2), T("y", 1), T("z", 0)]);
        Assert.Equal(["y"], fresh.Select(t => t.Id));
    }

    [Fact]
    public void Label_falls_back_to_carrier_and_number()
    {
        Assert.Equal("UPS 1Z999", Tracking.PackageTitle(Pkg("a", "pending")));
        Assert.Equal("Desk lamp", Tracking.PackageTitle(Pkg("a", "pending") with { CustomLabel = "Desk lamp" }));
    }
}

public class SessionStoreTests
{
    [Fact]
    public void Round_trips_encrypted_and_never_stores_plaintext()
    {
        var path = Path.Combine(Path.GetTempPath(), "nexus-tray-test-" + Guid.NewGuid() + ".bin");
        try
        {
            var store = new SessionStore(path);
            store.Save(new SavedSession("https://nexus.example", "refresh-secret-123", "XTor"));
            Assert.DoesNotContain("refresh-secret-123", Encoding.UTF8.GetString(File.ReadAllBytes(path)));
            Assert.Equal("refresh-secret-123", store.Load()!.RefreshToken);
            store.Clear();
            Assert.Null(store.Load());
        }
        finally
        {
            File.Delete(path);
        }
    }

    [Fact]
    public void Corrupted_file_loads_as_signed_out()
    {
        var path = Path.Combine(Path.GetTempPath(), "nexus-tray-test-" + Guid.NewGuid() + ".bin");
        File.WriteAllBytes(path, [1, 2, 3, 4]);
        Assert.Null(new SessionStore(path).Load());
        Assert.False(File.Exists(path));
    }
}

public class ApiClientTests
{
    [Theory]
    [InlineData("http://nexus.example")]
    [InlineData("ftp://nexus.example")]
    public void Rejects_non_https_servers(string url) =>
        Assert.Throws<ArgumentException>(() => NexusApiClient.ValidateServerUrl(new Uri(url)));

    [Fact]
    public void Allows_https_and_loopback_http()
    {
        Assert.Equal("https://nexus.example/", NexusApiClient.ValidateServerUrl(new Uri("https://nexus.example/some/path")).ToString());
        Assert.Equal("http://localhost:3001/", NexusApiClient.ValidateServerUrl(new Uri("http://localhost:3001")).ToString());
    }

    private sealed class Stub(Func<HttpRequestMessage, HttpResponseMessage> respond) : HttpMessageHandler
    {
        public List<string> Calls { get; } = [];
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Calls.Add(request.Method + " " + request.RequestUri!.AbsolutePath);
            return Task.FromResult(respond(request));
        }
    }

    private static HttpResponseMessage Json(HttpStatusCode code, string body) =>
        new(code) { Content = new StringContent(body, Encoding.UTF8, "application/json") };

    private const string Tokens = """
        {"accessToken":"a2","refreshToken":"r2","expiresInSeconds":900,"deviceId":"d","sessionId":"s",
         "user":{"id":"u","username":"xtor","displayName":"XTor","totpEnabled":true}}
        """;

    [Fact]
    public async Task Refreshes_once_on_401_and_reports_the_rotated_token()
    {
        var packagesCalls = 0;
        var stub = new Stub(req => req.RequestUri!.AbsolutePath switch
        {
            "/api/v1/auth/refresh" => Json(HttpStatusCode.OK, Tokens),
            "/api/v1/packages" when packagesCalls++ == 0 => Json(HttpStatusCode.Unauthorized, """{"error":{"code":"UNAUTHORIZED","message":"expired"}}"""),
            "/api/v1/packages" => Json(HttpStatusCode.OK, """{"packages":[]}"""),
            _ => Json(HttpStatusCode.NotFound, "{}")
        });
        using var api = new NexusApiClient(new Uri("https://nexus.example"), stub);
        var rotated = new List<string>();
        api.RefreshTokenRotated += rotated.Add;
        api.UseRefreshToken("r1");

        var list = await api.GetPackagesAsync();

        Assert.Empty(list.Packages);
        // one refresh to get a first access token, one more after the 401; each rotation is reported
        Assert.Equal(2, rotated.Count);
        Assert.All(rotated, t => Assert.Equal("r2", t));
        Assert.Contains("POST /api/v1/auth/refresh", stub.Calls);
    }

    [Fact]
    public async Task Surfaces_server_error_codes()
    {
        var stub = new Stub(_ => Json((HttpStatusCode)429, """{"error":{"code":"ACCOUNT_LOCKED","message":"Too many failed attempts."}}"""));
        using var api = new NexusApiClient(new Uri("https://nexus.example"), stub);
        var ex = await Assert.ThrowsAsync<NexusApiException>(() => api.SignInAsync("xtor", "wrong"));
        Assert.Equal("ACCOUNT_LOCKED", ex.Code);
        Assert.Equal(429, ex.Status);
    }
}

public class RemoteControlTests
{
    [Theory]
    [InlineData("lsass")]
    [InlineData("csrss.exe")]
    [InlineData("Nexus.Tray")]
    [InlineData("SVCHOST")]
    public void Never_closes_windows_or_nexus_processes(string name)
    {
        var (ok, message) = RemoteControlAgent.CloseApp(name);
        Assert.False(ok);
        Assert.Contains("stays running", message);
    }

    [Fact]
    public void Reports_an_app_that_is_not_running()
    {
        var (ok, message) = RemoteControlAgent.CloseApp("no-such-app-" + Guid.NewGuid().ToString("N"));
        Assert.False(ok);
        Assert.StartsWith("No running app", message);
    }

    [Fact]
    public void Captures_the_main_screen_as_jpeg()
    {
        var bytes = RemoteControlAgent.Capture(0);
        Assert.True(bytes.Length > 1000);
        Assert.Equal(new byte[] { 0xFF, 0xD8 }, bytes[..2]);
    }

    [Fact]
    public void Lists_at_least_one_screen()
    {
        var screens = RemoteControlAgent.ListScreens();
        Assert.NotEmpty(screens);
        Assert.Contains(screens, s => s.Primary);
    }

    [Fact]
    public void Profile_picture_is_cropped_to_a_256_px_centre_square_png()
    {
        var pixels = new byte[800 * 400 * 4];
        var wide = System.Windows.Media.Imaging.BitmapSource.Create(800, 400, 96, 96, System.Windows.Media.PixelFormats.Bgra32, null, pixels, 800 * 4);
        var bytes = MainWindow.CropToSquare(wide);
        Assert.True(bytes.Length < 512 * 1024);
        Assert.Equal(new byte[] { 0x89, 0x50, 0x4E, 0x47 }, bytes[..4]);
        var back = System.Windows.Media.Imaging.BitmapDecoder.Create(new System.IO.MemoryStream(bytes), System.Windows.Media.Imaging.BitmapCreateOptions.None, System.Windows.Media.Imaging.BitmapCacheOption.OnLoad).Frames[0];
        Assert.Equal(256, back.PixelWidth);
        Assert.Equal(256, back.PixelHeight);
    }

    [Fact]
    public async Task Sender_pictures_cache_none_and_pictures_on_disk_and_retry_pending()
    {
        var dir = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "nexus-senders-" + Guid.NewGuid().ToString("N"));
        var png = new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0x0D, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1F, 0x15, 0xC4, 0x89, 0, 0, 0, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0, 1, 0, 0, 5, 0, 1, 0x0D, 0x0A, 0x2D, 0xB4, 0, 0, 0, 0, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82 };
        var asked = new List<string>();
        Task<Nexus.Tray.Models.SenderAvatars> Fetch(IReadOnlyList<string> list)
        {
            asked.AddRange(list);
            var pics = new Dictionary<string, Nexus.Tray.Models.AvatarPicture> { ["pic@x.com"] = new("image/png", Convert.ToBase64String(png), "") };
            return Task.FromResult(new Nexus.Tray.Models.SenderAvatars(pics, ["later@x.com"]));
        }
        try
        {
            var first = new SenderPictures(dir);
            Assert.True(await first.LoadAsync(["Pic@x.com", "none@x.com", "later@x.com"], Fetch));
            Assert.NotNull(first.Get("pic@x.com"));
            Assert.Null(first.Get("none@x.com"));

            // a new run reads the disk: only the pending sender is asked again
            asked.Clear();
            var second = new SenderPictures(dir);
            await second.LoadAsync(["pic@x.com", "none@x.com", "later@x.com"], Fetch);
            Assert.Equal(["later@x.com"], asked);
            Assert.NotNull(second.Get("PIC@x.com"));
        }
        finally { System.IO.Directory.Delete(dir, true); }
    }

    [Fact]
    public void Package_countdown_reads_today_tomorrow_days_late_and_delivered()
    {
        var today = new DateTime(2026, 12, 5, 9, 0, 0, DateTimeKind.Local);
        Nexus.Tray.Models.PackageSummary P(string status, DateTime? eta) =>
            new("id", "1Z", "UPS", null, status, eta?.ToUniversalTime().ToString("o"), null, null, false, null);
        Assert.Equal("Arriving today", MainWindow.Countdown(P("in_transit", today.AddHours(8)), today));
        Assert.Equal("Arriving tomorrow", MainWindow.Countdown(P("in_transit", today.AddDays(1)), today));
        Assert.Equal("Arriving in 3 days", MainWindow.Countdown(P("in_transit", today.AddDays(3)), today));
        Assert.StartsWith("Running late", MainWindow.Countdown(P("in_transit", today.AddDays(-2)), today));
        Assert.Equal("No delivery date yet", MainWindow.Countdown(P("in_transit", null), today));
        Assert.Equal("Delivered", MainWindow.Countdown(P("delivered", null), today));
    }

    [Theory]
    [InlineData("2026-12-05T09:30:00-05:00")] // Saturday morning
    [InlineData("2026-12-07T16:59:00-05:00")] // Monday before 5 PM
    [InlineData("2026-12-09T23:10:00-05:00")] // Wednesday night
    public void WhenChoicesAreAllInTheFutureAndInOrder(string nowText)
    {
        var now = DateTimeOffset.Parse(nowText, System.Globalization.CultureInfo.InvariantCulture);
        var choices = MainWindow.WhenChoices(now);
        Assert.True(choices.Count >= 2);
        Assert.All(choices, c => Assert.True(c.At > now, c.Label));
        Assert.Equal(choices.OrderBy(c => c.At).Select(c => c.Label), choices.Select(c => c.Label));
        Assert.Equal(DayOfWeek.Monday, choices[^1].At.DayOfWeek);
    }

    [Fact]
    public void SpeakableTextDropsMarkdownAndLinks()
    {
        Assert.Equal("Your package from Amazon arrives today. Track it at a link",
            MainWindow.SpeakableText("**Your package** from [Amazon](https://amazon.com) arrives _today_.\n- Track it at https://example.com/t?x=1"));
    }

    [Theory]
    [InlineData("12*4+3", true)]
    [InlineData("(1500 - 200) / 4", true)]
    [InlineData("1,250 * 2", true)]
    [InlineData("10 / 0", false)]
    [InlineData("2026", false)]
    [InlineData("invoice 42", false)]
    [InlineData("1-800-555", false)]
    [InlineData("2026-12-05", false)]
    public void CalculatorOnlyTakesArithmetic(string q, bool ok)
    {
        Assert.Equal(ok, MainWindow.TryCalc(q, out var result));
        if (q == "12*4+3") Assert.Equal("51", result);
    }

    [Fact]
    public void TemplateNameIsTheFirstLineCutShort()
    {
        Assert.Equal("Thanks, got it", MainWindow.TemplateName("  Thanks, got it  \nI'll reply by Friday."));
        Assert.Equal(new string('a', 40) + "...", MainWindow.TemplateName(new string('a', 60)));
    }
}
