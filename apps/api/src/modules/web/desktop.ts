// "Claude's desktop" in the web console: give Claude a task on its own sandboxed desktop, answer its questions,
// see every step with its screenshot, and open the live view. Server text goes in with textContent only.

export const DESKTOP_RAIL_BUTTON = `
          <button class="rail-item" type="button" data-view="desktop">
            <svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="20" height="14" x="2" y="3" rx="2" /> <path d="M8 21h8" /> <path d="M12 17v4" /></svg>
            <span>Claude's desktop</span>
          </button>`;

export const DESKTOP_VIEW_HTML = `
          <div id="view-desktop" class="console-view hidden">
            <section class="flow-table-card">
              <div class="flow-table-header">
                <div>
                  <h2 class="flow-table-title">Claude's desktop</h2>
                  <span id="dt-status" class="field-help">Loading...</span>
                </div>
                <div class="action-row">
                  <button id="dt-live-btn" class="btn btn-sm btn-white" type="button">Watch live</button>
                </div>
              </div>
              <form id="dt-form" class="dt-form">
                <label class="dt-field"><span>What should Claude do?</span>
                  <textarea id="dt-instruction" class="field-input" rows="3" maxlength="4000" required placeholder="Find the cheapest flight from SJU to PHL on Jan 15 and tell me the airline and price."></textarea>
                </label>
                <div class="action-row"><button id="dt-start-btn" class="btn btn-sm btn-white" type="submit">Start task</button></div>
                <span class="field-help">Claude asks you here before it pays, sends, posts or signs up for anything. It never types passwords: when a site needs a login, sign in yourself from the live view.</span>
              </form>
            </section>
            <section class="flow-table-card">
              <div class="flow-table-header"><div><h2 class="flow-table-title">Tasks</h2></div></div>
              <div id="dt-tasks" class="dt-tasks"></div>
            </section>
          </div>`;

export const DESKTOP_CSS = `
.dt-form { display: flex; flex-direction: column; gap: 10px; padding: 16px; }
.dt-field { display: flex; flex-direction: column; gap: 4px; font-size: 13px; }
.dt-field textarea { resize: vertical; min-height: 72px; }
.dt-tasks { padding: 0 16px 16px; }
.dt-task { padding: 12px 0; border-top: 1px solid rgba(127, 127, 127, 0.18); }
.dt-head { display: flex; gap: 12px; align-items: flex-start; }
.dt-what { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
.dt-meta { display: block; font-size: 12px; opacity: 0.7; margin-top: 2px; }
.dt-result { margin: 8px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 14px; }
.dt-ask { margin-top: 8px; padding: 10px 12px; border-radius: 8px; border: 1px solid rgba(234, 179, 8, 0.6); }
.dt-ask p { margin: 0 0 8px; overflow-wrap: anywhere; }
.dt-steps { margin-top: 8px; display: flex; flex-direction: column; gap: 6px; font-size: 13px; }
.dt-step { overflow-wrap: anywhere; }
.dt-step img { display: block; max-width: min(100%, 640px); margin-top: 4px; border-radius: 6px; border: 1px solid rgba(127, 127, 127, 0.3); }
`;

export const DESKTOP_JS = String.raw`

// ---- Claude's desktop ----
VIEW_TITLES.desktop = "Claude's desktop";
var dtOpen = {};
var dtTimer = null;
var DT_STATES = { queued: "Waiting to start", running: "Working", awaiting_approval: "Needs your answer", completed: "Done", failed: "Stopped", cancelled: "Cancelled" };

function dtEl(tag, cls, text) {
  var el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}
function dtErr(err) { if (!err || err.status !== 401) showError(err instanceof Error ? err.message : "Request failed."); }
function dtButton(label, cls, onClick) {
  var b = dtEl("button", "btn btn-sm" + (cls ? " " + cls : ""), label);
  b.type = "button";
  b.addEventListener("click", function () { b.disabled = true; Promise.resolve(onClick()).catch(dtErr).finally(function () { b.disabled = false; }); });
  return b;
}
function dtPost(url, body) {
  return apiJson(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
}

async function loadDesktopData() {
  var data = await apiJson("/api/v1/desktop");
  document.getElementById("dt-status").textContent = data.enabled
    ? "$" + data.spentTodayUsd.toFixed(3) + " of $" + data.capUsd.toFixed(2) + " used today (UTC)."
    : "Not set up on this server yet.";
  document.getElementById("dt-live-btn").disabled = !data.enabled;
  document.getElementById("dt-start-btn").disabled = !data.enabled;
  var list = document.getElementById("dt-tasks");
  while (list.firstChild) list.removeChild(list.firstChild);
  if (!data.tasks.length) list.appendChild(dtEl("p", "field-help", "No tasks yet."));
  var active = false;
  for (var t of data.tasks) {
    if (t.state === "queued" || t.state === "running" || t.state === "awaiting_approval") active = true;
    list.appendChild(dtTask(t));
  }
  // while something is moving, this view refreshes itself
  clearTimeout(dtTimer);
  if (active) dtTimer = setTimeout(function () { if (activeView === "desktop") loadDesktopData().catch(dtErr); }, 4000);
}

function dtTask(t) {
  var box = dtEl("div", "dt-task");
  var head = dtEl("div", "dt-head");
  var what = dtEl("div", "dt-what", t.instruction);
  what.appendChild(dtEl("span", "dt-meta", [DT_STATES[t.state] || t.state, new Date(t.createdAt).toLocaleString(), t.steps + " steps", "$" + t.costUsd.toFixed(3)].join(" · ")));
  head.appendChild(what);
  var actions = dtEl("div", "action-row");
  if (t.state === "queued" || t.state === "running" || t.state === "awaiting_approval") {
    actions.appendChild(dtButton("Cancel", "btn-danger", async function () { await dtPost("/api/v1/desktop/tasks/" + t.id + "/cancel"); await loadDesktopData(); }));
  }
  actions.appendChild(dtButton(dtOpen[t.id] ? "Hide steps" : "Steps", "", async function () { dtOpen[t.id] = !dtOpen[t.id]; await loadDesktopData(); }));
  head.appendChild(actions);
  box.appendChild(head);
  if (t.state === "awaiting_approval" && t.question) {
    var ask = dtEl("div", "dt-ask");
    ask.appendChild(dtEl("p", "", t.question));
    var row = dtEl("div", "action-row");
    row.appendChild(dtButton("Yes, go ahead", "btn-white", async function () { await dtPost("/api/v1/desktop/tasks/" + t.id + "/decision", { decision: "approved" }); await loadDesktopData(); }));
    row.appendChild(dtButton("No", "", async function () { await dtPost("/api/v1/desktop/tasks/" + t.id + "/decision", { decision: "declined" }); await loadDesktopData(); }));
    ask.appendChild(row);
    box.appendChild(ask);
  }
  if (t.result) box.appendChild(dtEl("p", "dt-result", t.result));
  if (dtOpen[t.id]) {
    var steps = dtEl("div", "dt-steps", "Loading steps...");
    box.appendChild(steps);
    dtSteps(t.id, steps).catch(dtErr);
  }
  return box;
}

function dtDescribe(s) {
  var d = s.detail || {};
  if (s.kind === "action") {
    var input = d.input || {};
    var bits = [];
    if (input.coordinate) bits.push("at " + input.coordinate.join(","));
    if (input.text) bits.push(JSON.stringify(String(input.text).slice(0, 120)));
    if (input.scroll_direction) bits.push(input.scroll_direction);
    return d.name + (bits.length ? " " + bits.join(" ") : "");
  }
  if (s.kind === "ask") return "Asked you: " + d.question;
  if (s.kind === "error") return "Problem: " + (d.message || "");
  return (s.kind === "say" ? "Claude: " : "") + (d.text || "");
}

async function dtSteps(taskId, box) {
  var data = await apiJson("/api/v1/desktop/tasks/" + taskId);
  box.textContent = "";
  for (var s of data.steps) {
    var row = dtEl("div", "dt-step", new Date(s.at).toLocaleTimeString() + " " + dtDescribe(s));
    // screenshots only for the last steps and asked-for ones: the full list can be long
    if (s.hasScreenshot && (s.kind === "answer" || (s.detail && s.detail.name === "screenshot"))) row.appendChild(dtShot(taskId, s.id));
    box.appendChild(row);
  }
  if (!data.steps.length) box.textContent = "No steps yet.";
}

function dtShot(taskId, stepId) {
  var img = dtEl("img");
  img.alt = "Claude's screen at this step";
  img.loading = "lazy";
  var session = getStoredSession();
  if (!session) return img;
  fetch("/api/v1/desktop/tasks/" + taskId + "/steps/" + stepId + "/screenshot", { headers: { Authorization: "Bearer " + session.accessToken } })
    .then(function (r) { return r.ok ? r.blob() : null; })
    .then(function (b) { if (b) img.src = URL.createObjectURL(b); })
    .catch(function () {});
  return img;
}

document.getElementById("dt-form").addEventListener("submit", async function (e) {
  e.preventDefault();
  var field = document.getElementById("dt-instruction");
  var btn = document.getElementById("dt-start-btn");
  btn.disabled = true;
  try {
    await dtPost("/api/v1/desktop/tasks", { instruction: field.value });
    field.value = "";
    showSuccess("Claude is on it.");
    await loadDesktopData();
  } catch (err) { dtErr(err); } finally { btn.disabled = false; }
});

document.getElementById("dt-live-btn").addEventListener("click", async function () {
  // the tab opens first (in the click), so a pop-up blocker does not stop it; the ticket link follows
  var tab = window.open("about:blank", "_blank");
  try {
    var r = await dtPost("/api/v1/desktop/view");
    if (tab) tab.location.href = r.url; else window.location.href = r.url;
  } catch (err) { if (tab) tab.close(); dtErr(err); }
});
`;
