using System.Reflection;
using System.Windows;
using System.Windows.Threading;

namespace Nexus.Tray.Tests;

/// <summary>
/// One STA thread with the one WPF Application an AppDomain may have, with the tray's theme, shared by every test that
/// builds tray UI offscreen. Work runs on its dispatcher; an exception comes back to the test.
/// </summary>
internal static class WpfThread
{
    private static readonly Lazy<Dispatcher> Ui = new(() =>
    {
        Dispatcher? d = null;
        var ready = new ManualResetEventSlim();
        var t = new Thread(() =>
        {
            // relative pack URIs (the icon, fonts) are the tray's; the public setter refuses once the test host is known
            typeof(Application).GetField("_resourceAssembly", BindingFlags.NonPublic | BindingFlags.Static)!.SetValue(null, typeof(MainWindow).Assembly);
            var app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
            app.Resources.MergedDictionaries.Add(new ResourceDictionary { Source = new Uri("pack://application:,,,/Nexus.Tray;component/Theme.xaml") });
            d = Dispatcher.CurrentDispatcher;
            ready.Set();
            Dispatcher.Run();
        }) { IsBackground = true, Name = "WPF tests" };
        t.SetApartmentState(ApartmentState.STA);
        t.Start();
        ready.Wait();
        return d!;
    });

    public static void Run(Action work)
    {
        Exception? failure = null;
        Ui.Value.Invoke(() =>
        {
            SynchronizationContext.SetSynchronizationContext(new DispatcherSynchronizationContext(Dispatcher.CurrentDispatcher));
            try { work(); }
            catch (Exception ex) { failure = ex; }
        });
        if (failure is not null) throw new Xunit.Sdk.XunitException(failure.ToString());
    }
}
