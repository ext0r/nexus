using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;
using Microsoft.Win32;
using Nexus.Tray.Models;
using Nexus.Tray.Services;

namespace Nexus.Tray;

/// <summary>Profile settings: picture, display name (synced through the API to every client) and the accent preset (this PC only).</summary>
public partial class MainWindow
{
    private string? _avatarVersion;
    private ImageSource? _avatarImage;
    private byte[]? _pendingAvatar;
    private string _settingsNote = "";
    private readonly SenderPictures _senderPictures = new(SenderPictures.DefaultFolder);

    /// <summary>After a refresh: fetch pictures for senders in the list that are not cached yet, redraw if any arrived.</summary>
    private async Task LoadSenderPicturesAsync()
    {
        var senders = _threads.Select(t => Address(t.Participants.FirstOrDefault() ?? "")).OfType<string>();
        try
        {
            if (await _senderPictures.LoadAsync(senders, list => _api!.GetSenderAvatarsAsync(list))) RenderView();
        }
        catch (Exception ex) when (ex is NexusApiException or IOException or HttpRequestException or FormatException) { } // initials stay
    }

    private void OpenSettings_Click(object sender, RoutedEventArgs e)
    {
        if (NavSettings.IsChecked == true) RenderView();
        else NavSettings.IsChecked = true;
    }

    /// <summary>The sidebar footer and greeting; called whenever the name or picture changes.</summary>
    private void ShowIdentity()
    {
        UserLine.Text = _displayName;
        AvatarText.Text = Initial(_displayName);
        AvatarText.Visibility = _avatarImage is null ? Visibility.Visible : Visibility.Collapsed;
        AvatarCircle.Fill = _avatarImage is null ? (Brush)FindResource("RibbonDiagonal") : new ImageBrush(_avatarImage) { Stretch = Stretch.UniformToFill };
    }

    private static string Initial(string name) => name.Length > 0 ? char.ToUpperInvariant(name[0]).ToString() : "N";

    /// <summary>Picks up a name or picture changed on another device; the picture is fetched only when its version moves.</summary>
    private async Task SyncProfileAsync()
    {
        var profile = await Soft(_api!.GetProfileAsync());
        if (profile is null) return;
        var changed = profile.DisplayName != _displayName;
        if (changed) RememberName(profile.DisplayName);
        if (profile.AvatarUpdatedAt != _avatarVersion)
        {
            var picture = profile.AvatarUpdatedAt is null ? null : await Soft(_api.GetAvatarAsync());
            _avatarImage = picture is null ? null : Decode(Convert.FromBase64String(picture.Data));
            _avatarVersion = profile.AvatarUpdatedAt;
            changed = true;
        }
        if (changed) ShowIdentity();
    }

    private void RememberName(string name)
    {
        _displayName = name;
        if (_store.Load() is { } saved) _store.Save(saved with { DisplayName = name });
    }

    private static BitmapSource? Decode(byte[] bytes)
    {
        try
        {
            var image = new BitmapImage();
            image.BeginInit();
            image.CacheOption = BitmapCacheOption.OnLoad;
            image.StreamSource = new MemoryStream(bytes);
            image.EndInit();
            image.Freeze();
            return image;
        }
        catch (Exception ex) when (ex is NotSupportedException or FileFormatException or IOException) { return null; }
    }

    /// <summary>Centre square, 256 px, PNG (JPEG if the PNG is over the server's 512 KB cap).</summary>
    internal static byte[] CropToSquare(BitmapSource source, int size = 256)
    {
        var side = Math.Min(source.PixelWidth, source.PixelHeight);
        BitmapSource square = new CroppedBitmap(source, new Int32Rect((source.PixelWidth - side) / 2, (source.PixelHeight - side) / 2, side, side));
        var scale = (double)size / side;
        if (scale < 1) square = new TransformedBitmap(square, new ScaleTransform(scale, scale));
        BitmapEncoder encoder = new PngBitmapEncoder();
        encoder.Frames.Add(BitmapFrame.Create(square));
        using var png = new MemoryStream();
        encoder.Save(png);
        if (png.Length <= 512 * 1024) return png.ToArray();
        var jpeg = new JpegBitmapEncoder { QualityLevel = 85 };
        jpeg.Frames.Add(BitmapFrame.Create(square));
        using var small = new MemoryStream();
        jpeg.Save(small);
        return small.ToArray();
    }

    private void RenderSettings()
    {
        SetHeader("Settings", "Your name and picture show on every device signed in to Nexus. The accent colour is for this PC.");

        // ---- profile ----
        var profile = Card();
        var body = new StackPanel { Margin = new Thickness(20, 16, 20, 18) };
        profile.Children.Add(body);
        body.Children.Add(new TextBlock { Text = "Profile", FontSize = 20, FontWeight = FontWeights.Medium, Margin = new Thickness(0, 0, 0, 14) });

        var row = new DockPanel();
        var preview = _pendingAvatar is { } p ? Decode(p) : _avatarImage;
        var circle = new Grid { Width = 96, Height = 96, Margin = new Thickness(0, 0, 22, 0), VerticalAlignment = VerticalAlignment.Top };
        circle.Children.Add(new Ellipse { Fill = preview is null ? (Brush)FindResource("RibbonDiagonal") : new ImageBrush(preview) { Stretch = Stretch.UniformToFill } });
        if (preview is null)
            circle.Children.Add(new TextBlock { Text = Initial(_displayName), FontSize = 36, FontWeight = FontWeights.SemiBold, Foreground = Brushes.White, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center });
        AutomationProperties_SetName(circle, preview is null ? "Profile picture: initials" : "Profile picture");
        DockPanel.SetDock(circle, Dock.Left);
        row.Children.Add(circle);

        var right = new StackPanel();
        var pictureButtons = new WrapPanel { Margin = new Thickness(0, 0, 0, 16) };
        if (_pendingAvatar is not null)
        {
            pictureButtons.Children.Add(Glass("Save picture", async b =>
            {
                b.IsEnabled = false;
                try
                {
                    await _api!.SetAvatarAsync(_pendingAvatar);
                    _avatarImage = Decode(_pendingAvatar);
                    _pendingAvatar = null;
                    _avatarVersion = (await _api.GetProfileAsync()).AvatarUpdatedAt;
                    _settingsNote = "Picture saved. Your other devices pick it up on their next refresh.";
                    ShowIdentity();
                }
                catch (NexusApiException ex) { _settingsNote = ex.Message; }
                RenderView();
            }, primary: true));
            pictureButtons.Children.Add(Glass("Cancel", _ => { _pendingAvatar = null; _settingsNote = ""; RenderView(); return Task.CompletedTask; }));
        }
        else
        {
            pictureButtons.Children.Add(Glass("Upload picture", _ =>
            {
                var pick = new OpenFileDialog { Title = "Choose a profile picture", Filter = "Pictures (PNG, JPG, WebP)|*.png;*.jpg;*.jpeg;*.webp" };
                if (pick.ShowDialog(this) != true) return Task.CompletedTask;
                var source = Decode(File.ReadAllBytes(pick.FileName));
                if (source is null) { _settingsNote = "That file could not be read as a picture."; }
                else { _pendingAvatar = CropToSquare(source); _settingsNote = "This is how it will look. Save it to use it everywhere."; }
                RenderView();
                return Task.CompletedTask;
            }));
            var reset = Glass("Reset to initials", async b =>
            {
                b.IsEnabled = false;
                try
                {
                    await _api!.RemoveAvatarAsync();
                    _avatarImage = null; _avatarVersion = null;
                    _settingsNote = "Back to your initials.";
                    ShowIdentity();
                }
                catch (NexusApiException ex) { _settingsNote = ex.Message; }
                RenderView();
            });
            reset.IsEnabled = _avatarImage is not null;
            pictureButtons.Children.Add(reset);
        }
        right.Children.Add(pictureButtons);

        var nameRow = new DockPanel();
        var nameBox = new TextBox { Text = _displayName, Width = 280, MaxLength = 100, Margin = new Thickness(0, 0, 8, 0) };
        System.Windows.Automation.AutomationProperties.SetName(nameBox, "Display name");
        nameRow.Children.Add(Field("Display name", nameBox));
        var saveName = Glass("Save name", async b =>
        {
            var name = nameBox.Text.Trim();
            if (name.Length == 0) { _settingsNote = "Your name cannot be blank."; RenderView(); return; }
            b.IsEnabled = false;
            try
            {
                await _api!.SetDisplayNameAsync(name);
                RememberName(name);
                ShowIdentity();
                _settingsNote = "Name saved.";
            }
            catch (NexusApiException ex) { _settingsNote = ex.Message; }
            RenderView();
        }, primary: true);
        saveName.VerticalAlignment = VerticalAlignment.Bottom;
        saveName.HorizontalAlignment = HorizontalAlignment.Left;
        nameRow.Children.Add(saveName);
        right.Children.Add(nameRow);
        nameBox.KeyDown += (_, e) => { if (e.Key == System.Windows.Input.Key.Enter) saveName.RaiseEvent(new RoutedEventArgs(System.Windows.Controls.Primitives.ButtonBase.ClickEvent)); };
        row.Children.Add(right);
        body.Children.Add(row);

        if (_settingsNote.Length > 0)
            body.Children.Add(new TextBlock { Text = _settingsNote, Foreground = (Brush)FindResource("Text2"), FontSize = 13, Margin = new Thickness(0, 14, 0, 0), TextWrapping = TextWrapping.Wrap });
        Rows.Children.Add((UIElement)profile.Parent);

        // ---- accent ----
        var accent = Card();
        var abody = new StackPanel { Margin = new Thickness(20, 16, 20, 18) };
        accent.Children.Add(abody);
        abody.Children.Add(new TextBlock { Text = "Accent colour", FontSize = 20, FontWeight = FontWeights.Medium, Margin = new Thickness(0, 0, 0, 4) });
        abody.Children.Add(new TextBlock { Text = "Buttons, the active highlight and the glow behind Today.", Foreground = (Brush)FindResource("Muted"), FontSize = 13, Margin = new Thickness(0, 0, 0, 14) });
        var swatches = new WrapPanel();
        foreach (var preset in Accents.All)
        {
            var content = new StackPanel { Orientation = Orientation.Horizontal };
            content.Children.Add(new Ellipse { Width = 14, Height = 14, Fill = new SolidColorBrush(preset.Accent), Margin = new Thickness(0, 0, 8, 0), VerticalAlignment = VerticalAlignment.Center });
            content.Children.Add(new TextBlock { Text = preset.Name, VerticalAlignment = VerticalAlignment.Center });
            var chip = new RadioButton { Style = (Style)FindResource("Chip"), Content = content, IsChecked = preset.Name == Accents.Current, GroupName = "accent", Margin = new Thickness(0, 0, 8, 8) };
            System.Windows.Automation.AutomationProperties.SetName(chip, preset.Name + " accent");
            var name = preset.Name;
            chip.Checked += (_, _) => { if (Accents.Current != name) { Accents.Apply(name); RenderView(); } };
            swatches.Children.Add(chip);
        }
        abody.Children.Add(swatches);
        Rows.Children.Add((UIElement)accent.Parent);

        // ---- Ask backend: the classic assistant stays until Jarvis chat is verified ----
        var ask = Card();
        var kbody = new StackPanel { Margin = new Thickness(20, 16, 20, 18) };
        ask.Children.Add(kbody);
        kbody.Children.Add(new TextBlock { Text = "Ask Nexus", FontSize = 20, FontWeight = FontWeights.Medium, Margin = new Thickness(0, 0, 0, 4) });
        kbody.Children.Add(new TextBlock { Text = "Jarvis keeps one conversation and memory across this PC, the web and your phone, and runs Jobs. Classic is the previous assistant, kept until Jarvis is verified. Voice questions use Classic either way.", Foreground = (Brush)FindResource("Muted"), FontSize = 13, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 14) });
        var modes = new WrapPanel();
        foreach (var (label, classic) in new[] { ("Jarvis", false), ("Classic", true) })
        {
            var chip = new RadioButton { Style = (Style)FindResource("Chip"), Content = label, IsChecked = _askClassic == classic, GroupName = "askBackend", Margin = new Thickness(0, 0, 8, 8) };
            System.Windows.Automation.AutomationProperties.SetName(chip, "Ask Nexus uses " + label);
            chip.Checked += (_, _) => { if (_askClassic != classic) { SetAskBackend(classic); _bubbles.Clear(); _chat.Clear(); _jarvisLoaded = false; _jarvisConversationId = null; } };
            modes.Children.Add(chip);
        }
        kbody.Children.Add(modes);
        Rows.Children.Add((UIElement)ask.Parent);

        AddCompanionSettings();
        AddAlertSettings();
    }

    private static void AutomationProperties_SetName(DependencyObject d, string name) => System.Windows.Automation.AutomationProperties.SetName(d, name);
}
