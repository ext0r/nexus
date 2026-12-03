import { useEffect, useState } from "react";
import type { DesktopSession, PublicStatusResponse } from "../types";

interface AuthScreenProps {
  initialServerUrl: string;
  initialError: string | null;
  onAuthenticated: (session: DesktopSession) => void;
}

export function AuthScreen({ initialServerUrl, initialError, onAuthenticated }: AuthScreenProps) {
  const [serverUrl, setServerUrl] = useState(initialServerUrl);
  const [mode, setMode] = useState<"signin" | "bootstrap">("signin");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("XTor");
  const [password, setPassword] = useState("");
  const [deviceName, setDeviceName] = useState("Windows 11 Desktop");
  const [challengeToken, setChallengeToken] = useState<string | null>(null);
  const [totpCode, setTotpCode] = useState("");
  const [otpauthUri, setOtpauthUri] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(initialError);
  const [success, setSuccess] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [healthText, setHealthText] = useState("Checking VPS status...");
  const [healthState, setHealthState] = useState<"green" | "amber" | "grey">("grey");

  useEffect(() => {
    let active = true;
    async function probe() {
      try {
        await window.nexusDesktop.setServerUrl(serverUrl);
        const status = await window.nexusDesktop.request<PublicStatusResponse>({
          path: "/api/v1/status/public",
          unauthenticated: true
        });
        if (!active) return;
        setHealthText(`Service status: ${status.overallLabel}`);
        setHealthState(status.overallStatus === "operational" ? "green" : "amber");
      } catch {
        if (!active) return;
        setHealthText("Unable to reach server");
        setHealthState("grey");
      }
    }
    void probe();
    return () => {
      active = false;
    };
  }, [serverUrl]);

  async function handleSignIn(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setBusy(true);
    try {
      const res = await window.nexusDesktop.login({
        serverUrl,
        username: username.trim(),
        password,
        deviceName: deviceName.trim() || "Windows 11 Desktop"
      });
      if ("requires2fa" in res && res.requires2fa) {
        setChallengeToken(res.challengeToken);
        return;
      }
      if ("session" in res) {
        onAuthenticated(res.session);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign in failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleVerify2fa(e: React.FormEvent) {
    e.preventDefault();
    if (!challengeToken) return;
    setError(null);
    setBusy(true);
    try {
      const res = await window.nexusDesktop.verify2fa({
        challengeToken,
        code: totpCode.trim(),
        deviceName: deviceName.trim() || "Windows 11 Desktop"
      });
      onAuthenticated(res.session);
    } catch (err) {
      setError(err instanceof Error ? err.message : "2FA verification failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleBootstrap(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setBusy(true);
    try {
      const res = await window.nexusDesktop.bootstrapOwner({
        serverUrl,
        username: username.trim(),
        displayName: displayName.trim(),
        password
      });
      setOtpauthUri(res.totp.otpauthUri);
      setSuccess(`Owner account created for @${res.user.username}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to initialize owner account.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-viewport">
      <header className="win-titlebar">
        <span className="win-titlebar-logo">N</span>
        <span className="win-titlebar-text">Nexus</span>
        <span className="win-titlebar-badge">Windows Command Center</span>
      </header>

      <main className="auth-stage">
        <p className="auth-hero-kicker">Nexus Control Plane</p>
        <h1 className="auth-hero-title">
          Personal command center
          <br />
          Built for <strong>XTor and XCC</strong>
        </h1>

        <div className="status-pill" style={{ marginBottom: "18px" }}>
          <span
            className={`status-dot ${
              healthState === "green" ? "dot-green" : healthState === "amber" ? "dot-amber" : "dot-grey"
            }`}
          />
          <span>{healthText}</span>
        </div>

        <section className="auth-card">
          <div className="auth-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "signin"}
              className="auth-tab"
              onClick={() => {
                setMode("signin");
                setChallengeToken(null);
                setError(null);
              }}
            >
              Sign in
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "bootstrap"}
              className="auth-tab"
              onClick={() => {
                setMode("bootstrap");
                setChallengeToken(null);
                setError(null);
              }}
            >
              First-time setup
            </button>
          </div>

          {challengeToken ? (
            <form className="auth-form" onSubmit={handleVerify2fa}>
              {error && <div className="banner-error">{error}</div>}
              <h2 className="panel-title">Two-factor authentication</h2>
              <div className="field-group">
                <label className="field-label" htmlFor="desktop-totp">
                  6-digit authenticator code
                </label>
                <input
                  id="desktop-totp"
                  className="field-input"
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  required
                />
              </div>
              <div className="action-row">
                <button className="btn btn-white" type="submit" disabled={busy}>
                  Verify and enter
                </button>
                <button className="btn" type="button" onClick={() => setChallengeToken(null)}>
                  Back
                </button>
              </div>
            </form>
          ) : mode === "signin" ? (
            <form className="auth-form" onSubmit={handleSignIn}>
              {error && <div className="banner-error">{error}</div>}
              {success && <div className="banner-success">{success}</div>}
              <div className="field-group">
                <label className="field-label" htmlFor="desktop-server">
                  Central VPS URL
                </label>
                <input
                  id="desktop-server"
                  className="field-input"
                  value={serverUrl}
                  onChange={(e) => setServerUrl(e.target.value)}
                  required
                />
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor="desktop-user">
                  Username
                </label>
                <input
                  id="desktop-user"
                  className="field-input"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  required
                />
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor="desktop-pass">
                  Password
                </label>
                <input
                  id="desktop-pass"
                  type="password"
                  className="field-input"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor="desktop-dev">
                  Device label
                </label>
                <input
                  id="desktop-dev"
                  className="field-input"
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                />
              </div>
              <button className="btn btn-white" type="submit" disabled={busy}>
                {busy ? "Signing in..." : "Sign in"}
              </button>
            </form>
          ) : (
            <form className="auth-form" onSubmit={handleBootstrap}>
              {error && <div className="banner-error">{error}</div>}
              {success && <div className="banner-success">{success}</div>}
              <div className="field-group">
                <label className="field-label" htmlFor="boot-server">
                  Central VPS URL
                </label>
                <input
                  id="boot-server"
                  className="field-input"
                  value={serverUrl}
                  onChange={(e) => setServerUrl(e.target.value)}
                  required
                />
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor="boot-user">
                  Owner username
                </label>
                <input
                  id="boot-user"
                  className="field-input"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  required
                />
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor="boot-display">
                  Display name
                </label>
                <input
                  id="boot-display"
                  className="field-input"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  required
                />
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor="boot-pass">
                  Password (minimum 12 characters)
                </label>
                <input
                  id="boot-pass"
                  type="password"
                  className="field-input"
                  value={password}
                  minLength={12}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </div>
              {otpauthUri && <pre className="cli-pre">{otpauthUri}</pre>}
              <button className="btn btn-white" type="submit" disabled={busy}>
                {busy ? "Creating..." : "Initialize owner account"}
              </button>
            </form>
          )}
        </section>
      </main>
    </div>
  );
}
