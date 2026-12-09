// Turning on 2FA from the web console's Security page (enrolling a PC for Jarvis needs it). The setup key is shown
// once, for typing into an authenticator app; server text goes in with textContent only.

export const TWOFACTOR_VIEW_HTML = `
            <section id="tf-card" class="flow-table-card">
              <div class="flow-table-header"><div>
                <h2 class="flow-table-title">Two-factor sign-in (2FA)</h2>
                <span id="tf-status" class="field-help">Loading...</span>
              </div>
              <div class="action-row"><button id="tf-start" class="btn btn-sm btn-white hidden" type="button">Set up 2FA</button></div></div>
              <div id="tf-setup" class="tf-setup hidden">
                <ol class="tf-steps">
                  <li>Open an authenticator app on your phone (Google Authenticator, Microsoft Authenticator, 1Password...) and add an account.</li>
                  <li>On this phone, tap <a id="tf-link" href="#">add to authenticator</a>. Otherwise choose "enter a setup key" and type:<code id="tf-key" class="tf-key"></code></li>
                  <li>Type the 6-digit code the app shows:</li>
                </ol>
                <form id="tf-form" class="tf-form">
                  <label for="tf-code" class="sr-only">6-digit code</label>
                  <input id="tf-code" class="field-input" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required>
                  <button class="btn btn-white" type="submit">Turn on 2FA</button>
                </form>
              </div>
            </section>`;

export const TWOFACTOR_CSS = `
.tf-setup { padding: 0 16px 16px; }
.tf-steps { margin: 0 0 12px; padding-left: 20px; line-height: 1.6; }
.tf-key { display: block; margin-top: 6px; font-size: 15px; letter-spacing: 0.08em; overflow-wrap: anywhere; user-select: all; }
.tf-form { display: flex; gap: 8px; flex-wrap: wrap; }
.tf-form .field-input { width: 140px; }
`;

export const TWOFACTOR_JS = String.raw`

// ---- 2FA ----
async function loadTwoFactor() {
  var s = await apiJson("/api/v1/auth/2fa");
  document.getElementById("tf-status").textContent = s.enabled
    ? "On. Signing in and enrolling a PC for Jarvis ask for a code from your authenticator app."
    : "Off. Turn it on to enroll a PC for Jarvis (Windows app: Settings → Jarvis on this PC) and to protect sign-in.";
  document.getElementById("tf-start").classList.toggle("hidden", s.enabled);
  if (s.enabled) document.getElementById("tf-setup").classList.add("hidden");
}

document.getElementById("tf-start").addEventListener("click", async function () {
  try {
    var r = await apiJson("/api/v1/auth/2fa/setup", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    var uri = r.otpauthUri;
    var key = new URL(uri).searchParams.get("secret") || "";
    document.getElementById("tf-key").textContent = key.replace(/(.{4})/g, "$1 ").trim();
    document.getElementById("tf-link").setAttribute("href", uri);
    document.getElementById("tf-setup").classList.remove("hidden");
    document.getElementById("tf-code").focus();
  } catch (err) { if (!err || err.status !== 401) showError(err instanceof Error ? err.message : "2FA setup failed."); }
});

document.getElementById("tf-form").addEventListener("submit", async function (ev) {
  ev.preventDefault();
  var code = document.getElementById("tf-code").value.trim();
  try {
    await apiJson("/api/v1/auth/2fa/enable", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: code }) });
    document.getElementById("tf-code").value = "";
    document.getElementById("tf-key").textContent = "";
    showSuccess("2FA is on.");
    await loadTwoFactor();
  } catch (err) { if (!err || err.status !== 401) showError(err instanceof Error ? err.message : "That code did not work. Try the newest one."); }
});
`;
