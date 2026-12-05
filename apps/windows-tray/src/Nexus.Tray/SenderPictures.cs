using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Windows.Media;
using Nexus.Tray.Services;

namespace Nexus.Tray;

/// <summary>
/// Sender pictures (Gravatar, through the Nexus server), cached on disk per sender:
/// {sha256}.img holds a picture, {sha256}.none records "this sender has none". Senders without a
/// picture keep their initial. "None" is rechecked after a week, pictures after a month.
/// </summary>
internal sealed class SenderPictures(string folder)
{
    private readonly Dictionary<string, ImageSource?> _known = new(StringComparer.OrdinalIgnoreCase);

    public static string DefaultFolder => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Nexus", "senders");

    internal static string Key(string email) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(email.Trim().ToLowerInvariant()))).ToLowerInvariant();

    public ImageSource? Get(string? email) => email is not null && _known.TryGetValue(email, out var img) ? img : null;

    /// <summary>Fills the cache for these senders; true if a new picture appeared (the view should redraw).</summary>
    public async Task<bool> LoadAsync(IEnumerable<string> emails, Func<IReadOnlyList<string>, Task<Nexus.Tray.Models.SenderAvatars>> fetch)
    {
        var ask = new List<string>();
        var added = false;
        foreach (var email in emails.Select(e => e.Trim().ToLowerInvariant()).Distinct())
        {
            if (_known.ContainsKey(email)) continue;
            var key = Path.Combine(folder, Key(email));
            if (Fresh(key + ".img", TimeSpan.FromDays(30)) && Decode(File.ReadAllBytes(key + ".img")) is { } cached) { _known[email] = cached; added = true; }
            else if (Fresh(key + ".none", TimeSpan.FromDays(7))) _known[email] = null;
            else ask.Add(email);
        }
        if (ask.Count == 0) return added;

        Directory.CreateDirectory(folder);
        var answer = await fetch(ask.Take(50).ToList());
        var pending = new HashSet<string>(answer.Pending, StringComparer.OrdinalIgnoreCase);
        foreach (var email in ask.Take(50))
        {
            if (pending.Contains(email)) continue; // not checked yet; ask again on the next refresh
            var key = Path.Combine(folder, Key(email));
            if (answer.Avatars.TryGetValue(email, out var pic) && Decode(Convert.FromBase64String(pic.Data)) is { } img)
            {
                File.WriteAllBytes(key + ".img", Convert.FromBase64String(pic.Data));
                File.Delete(key + ".none");
                _known[email] = img;
                added = true;
            }
            else
            {
                File.WriteAllText(key + ".none", "");
                _known[email] = null;
            }
        }
        return added;
    }

    private static bool Fresh(string path, TimeSpan maxAge) => File.Exists(path) && DateTime.UtcNow - File.GetLastWriteTimeUtc(path) < maxAge;

    private static ImageSource? Decode(byte[] bytes)
    {
        try
        {
            var image = new System.Windows.Media.Imaging.BitmapImage();
            image.BeginInit();
            image.CacheOption = System.Windows.Media.Imaging.BitmapCacheOption.OnLoad;
            image.DecodePixelWidth = 96;
            image.StreamSource = new MemoryStream(bytes);
            image.EndInit();
            image.Freeze();
            return image;
        }
        catch (Exception ex) when (ex is NotSupportedException or FileFormatException or IOException) { return null; }
    }
}
