// M6: the Jarvis workspace in the web console: chat, Jobs and approvals, memory (with history and dreaming
// proposals), skills (test, approve, roll back), activity and permissions, kept live by the jarvis.* socket events.
// The script is appended to the console's own module (LOGIN_JS), so it uses apiJson, setActiveView and friends.
// Everything from the server is put on the page with textContent, never as HTML.

export const JARVIS_RAIL_BUTTON = `
          <button class="rail-item" type="button" data-view="jarvis">
            <svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" /> <path d="M19 17l.8 2.2L22 20l-2.2.8L19 23l-.8-2.2L16 20l2.2-.8z" /></svg>
            <span>Jarvis</span>
            <span id="rail-jarvis-badge" class="rail-badge hidden">0</span>
          </button>`;

export const JARVIS_VIEW_HTML = `
          <div id="view-jarvis" class="console-view hidden">
            <section id="jv-unavailable" class="flow-table-card hidden" aria-live="polite">
              <div class="flow-table-header"><div>
                <h2 class="flow-table-title">Jarvis isn't available on this server</h2>
                <span class="field-help">This Nexus server doesn't run Jarvis yet. The Assistant page still works.</span>
              </div></div>
            </section>
            <div id="jv-shell">
              <div class="jv-tabs" role="tablist" aria-label="Jarvis sections">
                <button class="tab-btn" type="button" role="tab" data-jtab="chat" aria-selected="true">Chat</button>
                <button class="tab-btn" type="button" role="tab" data-jtab="jobs" aria-selected="false">Jobs <span id="jv-approvals-count" class="rail-badge hidden">0</span></button>
                <button class="tab-btn" type="button" role="tab" data-jtab="memory" aria-selected="false">Memory <span id="jv-proposals-count" class="rail-badge hidden">0</span></button>
                <button class="tab-btn" type="button" role="tab" data-jtab="skills" aria-selected="false">Skills</button>
                <button class="tab-btn" type="button" role="tab" data-jtab="activity" aria-selected="false">Activity</button>
                <button class="tab-btn" type="button" role="tab" data-jtab="permissions" aria-selected="false">Permissions</button>
                <button id="jv-stop-btn" class="btn btn-sm btn-danger jv-stop" type="button" title="Cancels every running Job and ends any keyboard or mouse session">Emergency stop</button>
              </div>

              <section id="jv-tab-chat" class="flow-table-card chat-card jv-tab" role="tabpanel">
                <div class="flow-table-header">
                  <div>
                    <h2 class="flow-table-title">Chat with Jarvis</h2>
                    <span class="field-help">Ask answers from what Jarvis knows. Do it starts a Job: anything that changes something waits for your approval in Jobs.</span>
                  </div>
                  <div class="action-row">
                    <label for="jv-conv-select" class="sr-only">Conversation</label>
                    <select id="jv-conv-select" class="field-input jv-select"><option value="">New conversation</option></select>
                  </div>
                </div>
                <div id="jv-chat-log" class="chat-log" role="log" aria-live="polite"></div>
                <form id="jv-chat-form" class="chat-form">
                  <label for="jv-chat-input" class="sr-only">Message to Jarvis</label>
                  <textarea id="jv-chat-input" rows="2" maxlength="4000" placeholder="Ask Jarvis, or tell it what to do" required></textarea>
                  <button id="jv-ask-btn" class="btn btn-white" type="submit">Ask</button>
                  <button id="jv-do-btn" class="btn" type="button">Do it</button>
                </form>
              </section>

              <section id="jv-tab-jobs" class="flow-table-card jv-tab hidden" role="tabpanel">
                <div class="flow-table-header"><div>
                  <h2 class="flow-table-title">Jobs</h2>
                  <span class="field-help">Newest first. Select a Job to see its steps, approve or deny what waits, pause, resume or cancel it.</span>
                </div></div>
                <div class="jv-split">
                  <div class="table-scroll"><table class="flow-table">
                    <thead><tr><th scope="col">Job</th><th scope="col">State</th><th scope="col">Updated</th></tr></thead>
                    <tbody id="jv-jobs-tbody"><tr><td colspan="3">Loading...</td></tr></tbody>
                  </table></div>
                  <div id="jv-job-detail" class="jv-detail" aria-live="polite"><p class="field-help">No Job selected.</p></div>
                </div>
              </section>

              <section id="jv-tab-memory" class="flow-table-card jv-tab hidden" role="tabpanel">
                <div class="flow-table-header">
                  <div>
                    <h2 class="flow-table-title">Memory</h2>
                    <span class="field-help">What Jarvis remembers about you. Confirmed came from you; inferred is Jarvis's reading of your chats.</span>
                  </div>
                </div>
                <div class="jv-card">
                  <h3 class="jv-h3">Dreaming</h3>
                  <p class="field-help">When on, Jarvis now and then reads your new chat messages (never what it saw on your PC) and saves plain facts as inferred. Anything it would merge, correct or add as an instruction waits here for you.</p>
                  <div class="action-row">
                    <label class="jv-switch"><input id="jv-dream-toggle" type="checkbox"> <span>Dreaming on</span></label>
                    <button id="jv-dream-run" class="btn btn-sm" type="button">Dream now</button>
                    <span id="jv-dream-status" class="field-help tabular"></span>
                  </div>
                  <div id="jv-proposals"></div>
                </div>
                <form id="jv-mem-add" class="jv-card jv-inline">
                  <label for="jv-mem-content" class="sr-only">New memory</label>
                  <input id="jv-mem-content" class="field-input" maxlength="1000" placeholder="Tell Jarvis something to remember" required>
                  <label for="jv-mem-category" class="sr-only">Category</label>
                  <select id="jv-mem-category" class="field-input jv-select">
                    <option>fact</option><option>preference</option><option>person</option><option>project</option><option>routine</option><option>instruction</option><option>other</option>
                  </select>
                  <button class="btn btn-white btn-sm" type="submit">Remember</button>
                </form>
                <form id="jv-mem-search" class="jv-card jv-inline" role="search">
                  <label for="jv-mem-q" class="sr-only">Search memory</label>
                  <input id="jv-mem-q" class="field-input" maxlength="500" placeholder="Search memory">
                  <button class="btn btn-sm" type="submit">Search</button>
                </form>
                <div class="table-scroll"><table class="flow-table">
                  <thead><tr><th scope="col">Memory</th><th scope="col">Status</th><th scope="col">Updated</th><th scope="col">Actions</th></tr></thead>
                  <tbody id="jv-mem-tbody"><tr><td colspan="4">Loading...</td></tr></tbody>
                </table></div>
              </section>

              <section id="jv-tab-skills" class="flow-table-card jv-tab hidden" role="tabpanel">
                <div class="flow-table-header"><div>
                  <h2 class="flow-table-title">Skills</h2>
                  <span class="field-help">Saved ways of doing things. A version runs only after a dry-run test and your approval; roll back by activating an earlier version.</span>
                </div></div>
                <div class="jv-split">
                  <div class="table-scroll"><table class="flow-table">
                    <thead><tr><th scope="col">Skill</th><th scope="col">Active</th><th scope="col">Latest</th></tr></thead>
                    <tbody id="jv-skills-tbody"><tr><td colspan="3">Loading...</td></tr></tbody>
                  </table></div>
                  <div id="jv-skill-detail" class="jv-detail"><p class="field-help">No skill selected.</p></div>
                </div>
              </section>

              <section id="jv-tab-activity" class="flow-table-card jv-tab hidden" role="tabpanel">
                <div class="flow-table-header"><div>
                  <h2 class="flow-table-title">Activity</h2>
                  <span class="field-help">Every decision and action Jarvis took, newest first.</span>
                </div></div>
                <div class="table-scroll"><table class="flow-table">
                  <thead><tr><th scope="col">Time</th><th scope="col">Event</th><th scope="col">Tool</th><th scope="col">Detail</th></tr></thead>
                  <tbody id="jv-activity-tbody"><tr><td colspan="4">Loading...</td></tr></tbody>
                </table></div>
              </section>

              <section id="jv-tab-permissions" class="flow-table-card jv-tab hidden" role="tabpanel">
                <div class="flow-table-header"><div>
                  <h2 class="flow-table-title">Permissions</h2>
                  <span class="field-help">0 off, 1 observe, 2 prepare, 3 ask before each action, 4 act on its own (some actions always ask). A change applies to Jarvis's very next step.</span>
                </div></div>
                <div class="table-scroll"><table class="flow-table">
                  <thead><tr><th scope="col">Scope</th><th scope="col">Level</th></tr></thead>
                  <tbody id="jv-perm-tbody"><tr><td colspan="2">Loading...</td></tr></tbody>
                </table></div>
              </section>
            </div>
          </div>`;

export const JARVIS_CSS = `
.jv-tabs { display: flex; flex-wrap: wrap; align-items: center; gap: 2px; margin-bottom: 14px; }
.jv-stop { margin-left: auto; }
.jv-split { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px; align-items: start; }
@media (max-width: 900px) { .jv-split { grid-template-columns: minmax(0, 1fr); } }
.jv-detail, .jv-card { padding: 16px 20px; display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.jv-card { border-bottom: 1px solid rgba(255, 255, 255, 0.06); }
.jv-inline { flex-direction: row; flex-wrap: wrap; align-items: center; }
.jv-inline .field-input { flex: 1 1 220px; }
.jv-select { width: auto; min-width: 0; max-width: 260px; }
.jv-h3 { font-size: 14px; font-weight: 600; color: var(--nx-text-primary); margin: 0; }
.jv-step { border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 12px; padding: 12px 14px; display: flex; flex-direction: column; gap: 6px; }
.jv-step.is-waiting { border-color: #7C5CFF; }
.jv-step pre, .jv-pre { margin: 0; padding: 8px 10px; background: #0E0C0F; border-radius: 8px; font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 220px; overflow: auto; }
.jv-tag { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 12px; background: #1F1D24; color: var(--nx-text-muted); }
.jv-tag.is-good { background: #12301F; color: #86EFAC; }
.jv-tag.is-warn { background: #3A2A10; color: #FCD34D; }
.jv-tag.is-bad { background: #3B1518; color: #FCA5A5; }
.jv-row-btn { background: none; border: 0; padding: 0; color: inherit; text-align: left; cursor: pointer; font: inherit; }
.jv-row-btn:focus-visible { outline: 2px solid var(--nx-pill-active-bg); outline-offset: 2px; }
tr.is-selected td { background: #16161A; }
.jv-switch { display: inline-flex; align-items: center; gap: 8px; min-height: 44px; cursor: pointer; }
.jv-switch input { width: 18px; height: 18px; }
.jv-actions { display: flex; flex-wrap: wrap; gap: 8px; }
`;

export const JARVIS_JS = String.raw`

// ---- Jarvis workspace (M6) ----
VIEW_TITLES.jarvis = "Jarvis";
var jvTab = "chat";
var jvConversation = null;
var jvSelectedJob = null;
var jvSelectedSkill = null;
var jvAvailable = null;
var jvRefreshTimer = null;
var jvJobPoll = null;

function jvEl(tag, attrs, children) {
  var el = document.createElement(tag);
  if (attrs) for (var k in attrs) {
    if (k === "text") el.textContent = attrs[k];
    else if (k === "class") el.className = attrs[k];
    else if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), attrs[k]);
    else el.setAttribute(k, attrs[k]);
  }
  for (var c of children || []) if (c) el.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  return el;
}
function jvTime(iso) { return iso ? new Date(iso).toLocaleString() : ""; }
function jvTagClass(s) {
  s = String(s || "").toLowerCase();
  if (s === "completed" || s === "succeeded" || s === "confirmed" || s === "approved" || s === "accepted" || s === "tested") return "jv-tag is-good";
  if (s.indexOf("await") === 0 || s === "paused" || s === "uncertain" || s === "inferred" || s === "pending" || s === "draft" || s === "dispatched") return "jv-tag is-warn";
  if (s === "failed" || s === "cancelled" || s === "denied" || s === "expired" || s === "rejected" || s === "stale") return "jv-tag is-bad";
  return "jv-tag";
}
function jvTag(s) { return jvEl("span", { class: jvTagClass(s), text: String(s).replace(/_/g, " ").toLowerCase() }); }
function jvClear(el) { while (el && el.firstChild) el.removeChild(el.firstChild); }
function jvRows(tbody, cols, rows, empty) {
  jvClear(tbody);
  if (!rows.length) { tbody.appendChild(jvEl("tr", null, [jvEl("td", { colspan: String(cols), text: empty })])); return; }
  for (var r of rows) tbody.appendChild(r);
}
function jvErr(err) { showError(err instanceof Error ? err.message : "Jarvis request failed."); }
async function jvApi(url, method, body) {
  var opts = { method: method || "GET" };
  if (body !== undefined) { opts.headers = { "Content-Type": "application/json" }; opts.body = JSON.stringify(body); }
  return apiJson(url, opts);
}

function jvSetTab(name) {
  jvTab = name;
  for (var b of document.querySelectorAll("[data-jtab]")) b.setAttribute("aria-selected", b.getAttribute("data-jtab") === name ? "true" : "false");
  for (var p of document.querySelectorAll(".jv-tab")) p.classList.toggle("hidden", p.id !== "jv-tab-" + name);
  void loadJarvisData();
}

// the live server may not run Jarvis yet: say so once instead of failing every view
async function jvCheckAvailable() {
  if (jvAvailable !== null) return jvAvailable;
  try { await jvApi("/api/v1/jarvis/permissions"); jvAvailable = true; }
  catch (err) { if (err && err.status === 404) jvAvailable = false; else throw err; }
  document.getElementById("jv-unavailable").classList.toggle("hidden", jvAvailable);
  document.getElementById("jv-shell").classList.toggle("hidden", !jvAvailable);
  return jvAvailable;
}

async function loadJarvisData() {
  try {
    if (!(await jvCheckAvailable())) return;
    void jvLoadCounts();
    if (jvTab === "chat") await jvLoadConversations();
    else if (jvTab === "jobs") await jvLoadJobs();
    else if (jvTab === "memory") await jvLoadMemory();
    else if (jvTab === "skills") await jvLoadSkills();
    else if (jvTab === "activity") await jvLoadActivity();
    else if (jvTab === "permissions") await jvLoadPermissions();
  } catch (err) { if (!err || err.status !== 401) jvErr(err); }
}

function jvBadge(id, n) {
  var b = document.getElementById(id);
  if (!b) return;
  b.textContent = String(n);
  b.classList.toggle("hidden", !n);
}
var jvCountsAt = 0;
async function jvLoadCounts(force) {
  // badges are a hint: at most one refresh every 10 s unless something just changed
  if (!force && Date.now() - jvCountsAt < 10000) return;
  jvCountsAt = Date.now();
  try {
    var jobs = (await jvApi("/api/v1/jarvis/jobs?limit=50")).jobs;
    var waiting = jobs.filter(function (j) { return j.state === "AWAITING_APPROVAL" || j.state === "AWAITING_INPUT"; }).length;
    jvBadge("jv-approvals-count", waiting);
    var proposals = [];
    try { proposals = (await jvApi("/api/v1/jarvis/memory/proposals")).proposals; } catch (e) { if (!e || e.status !== 404) throw e; }
    jvBadge("jv-proposals-count", proposals.length);
    jvBadge("rail-jarvis-badge", waiting + proposals.length);
  } catch (err) { /* counts are a hint; the tabs show the truth */ }
}

// ---- chat ----
async function jvLoadConversations() {
  var sel = document.getElementById("jv-conv-select");
  var list = (await jvApi("/api/v1/jarvis/conversations?limit=30")).conversations;
  jvClear(sel);
  sel.appendChild(jvEl("option", { value: "", text: "New conversation" }));
  for (var c of list) {
    var o = jvEl("option", { value: c.id, text: c.title });
    if (c.id === jvConversation) o.selected = true;
    sel.appendChild(o);
  }
}
function jvSay(role, text, meta, isError) {
  var log = document.getElementById("jv-chat-log");
  var el = jvEl("div", { class: "chat-msg " + (role === "user" ? "from-user" : "from-nexus") + (isError ? " is-error" : ""), text: text });
  if (meta) el.appendChild(jvEl("div", { class: "chat-meta", text: meta }));
  log.appendChild(el);
  log.scrollTop = log.scrollHeight;
  return el;
}
async function jvOpenConversation(id) {
  jvConversation = id || null;
  jvClear(document.getElementById("jv-chat-log"));
  if (!id) return;
  var data = await jvApi("/api/v1/jarvis/conversations/" + encodeURIComponent(id));
  for (var m of data.messages) jvSay(m.role, m.content, m.role === "assistant" ? m.model : null);
}
async function jvAsk(text) {
  var btn = document.getElementById("jv-ask-btn");
  btn.disabled = true;
  jvSay("user", text);
  var thinking = jvSay("assistant", "Thinking...");
  try {
    var tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    var body = { message: text, timeZone: tz };
    if (jvConversation) body.conversationId = jvConversation;
    var res = await jvApi("/api/v1/jarvis/chat", "POST", body);
    thinking.remove();
    jvConversation = res.conversation.id;
    jvSay("assistant", res.message.content, res.model);
    void jvLoadConversations();
  } catch (err) {
    thinking.remove();
    jvSay("assistant", err instanceof Error ? err.message : "Jarvis did not answer.", null, true);
  } finally { btn.disabled = false; }
}
async function jvDo(text) {
  try {
    var body = { objective: text };
    if (jvConversation) body.conversationId = jvConversation;
    var res = await jvApi("/api/v1/jarvis/jobs", "POST", body);
    jvSay("user", text);
    jvSay("assistant", "Started a Job. Follow it, and approve anything it asks, in Jobs.");
    jvSelectedJob = res.job.id;
    jvSetTab("jobs");
  } catch (err) { jvErr(err); }
}

// ---- jobs ----
async function jvLoadJobs() {
  var jobs = (await jvApi("/api/v1/jarvis/jobs?limit=50")).jobs;
  jvRows(document.getElementById("jv-jobs-tbody"), 3, jobs.map(function (j) {
    var tr = jvEl("tr", j.id === jvSelectedJob ? { class: "is-selected" } : null, [
      jvEl("td", null, [jvEl("button", { class: "jv-row-btn", type: "button", text: j.objective.length > 90 ? j.objective.slice(0, 87) + "..." : j.objective, onclick: function () { jvSelectedJob = j.id; void jvLoadJobs(); } })]),
      jvEl("td", null, [jvTag(j.state)]),
      jvEl("td", { class: "tabular", text: jvTime(j.updatedAt) })
    ]);
    return tr;
  }), "No Jobs yet. Use Do it in Chat to start one.");
  if (jvSelectedJob) await jvShowJob(jvSelectedJob);
}
async function jvShowJob(id) {
  var box = document.getElementById("jv-job-detail");
  var data = await jvApi("/api/v1/jarvis/jobs/" + encodeURIComponent(id));
  var j = data.job;
  jvClear(box);
  box.appendChild(jvEl("h3", { class: "jv-h3", text: j.objective }));
  box.appendChild(jvEl("div", { class: "jv-actions" }, [jvTag(j.state), j.model ? jvEl("span", { class: "field-help", text: j.model }) : null, j.dryRun ? jvTag("dry run") : null, j.privateContext ? jvTag("private") : null]));
  if (j.outcome) box.appendChild(jvEl("p", { class: "jv-pre", text: j.outcome }));
  var finished = j.state === "COMPLETED" || j.state === "FAILED" || j.state === "CANCELLED";
  // the socket pushes changes; this covers a socket that is down (polling mode) while a Job is in progress
  clearTimeout(jvJobPoll);
  // one request every 4 s (the API allows 120 a minute); the list reloads only when the state moved
  if (!finished) jvJobPoll = setTimeout(async function () {
    if (activeView !== "jarvis" || jvTab !== "jobs" || jvSelectedJob !== id) return;
    try {
      var now = (await jvApi("/api/v1/jarvis/jobs/" + encodeURIComponent(id))).job.state;
      if (now !== j.state) await jvLoadJobs(); else await jvShowJob(id);
    } catch (err) { /* the next owner action or socket event refreshes */ }
  }, 4000);
  if (!finished) {
    var act = jvEl("div", { class: "jv-actions" });
    var ctl = function (verb, label, danger) {
      act.appendChild(jvEl("button", { class: "btn btn-sm" + (danger ? " btn-danger" : ""), type: "button", text: label, onclick: async function () {
        try { await jvApi("/api/v1/jarvis/jobs/" + encodeURIComponent(id) + "/" + verb, "POST"); await jvLoadJobs(); } catch (err) { jvErr(err); }
      } }));
    };
    if (j.state === "PAUSED" || j.pauseRequested) ctl("resume", "Resume"); else ctl("pause", "Pause");
    ctl("cancel", "Cancel Job", true);
    box.appendChild(act);
  }
  for (var s of data.steps) box.appendChild(jvStepCard(id, s));
  if (j.state === "COMPLETED" && !j.skillVersionId) {
    box.appendChild(jvEl("button", { class: "btn btn-sm", type: "button", text: "Turn into a skill", onclick: async function () {
      var name = prompt("Skill name (letters, digits, dashes)");
      if (!name) return;
      var description = prompt("What does the skill do?") || name;
      try { await jvApi("/api/v1/jarvis/skills/from-job/" + encodeURIComponent(id), "POST", { name: name, description: description }); showSuccess("Draft skill saved. Test and approve it in Skills."); }
      catch (err) { jvErr(err); }
    } }));
  }
}
function jvStepCard(jobId, s) {
  var waiting = s.status === "awaiting_approval";
  var card = jvEl("div", { class: "jv-step" + (waiting || s.status === "uncertain" ? " is-waiting" : "") }, [
    jvEl("div", { class: "jv-actions" }, [jvEl("strong", { text: (s.seq + 1) + ". " + s.toolId }), jvTag(s.status), s.verified === true ? jvTag("verified") : null]),
    s.tool ? jvEl("span", { class: "field-help", text: s.tool.description }) : null,
    s.reason ? jvEl("span", { text: "Why: " + s.reason }) : null,
    jvEl("pre", { text: JSON.stringify(s.input, null, 2) }),
    s.tool && s.tool.reversible ? jvEl("span", { class: "field-help", text: "Undo: " + s.tool.reversible }) : null,
    s.error ? jvEl("span", { class: "chat-msg is-error", text: s.error }) : null
  ]);
  if (waiting) {
    var decide = async function (approve) {
      try { await jvApi("/api/v1/jarvis/jobs/" + encodeURIComponent(jobId) + "/approve", "POST", { stepId: s.id, approve: approve, inputDigest: s.inputDigest }); await jvLoadJobs(); }
      catch (err) { jvErr(err); await jvLoadJobs(); }
    };
    card.appendChild(jvEl("div", { class: "jv-actions" }, [
      jvEl("button", { class: "btn btn-white btn-sm", type: "button", text: "Approve", onclick: function () { decide(true); } }),
      jvEl("button", { class: "btn btn-sm", type: "button", text: "Deny", onclick: function () { decide(false); } }),
      s.approvalExpiresAt ? jvEl("span", { class: "field-help", text: "Expires " + jvTime(s.approvalExpiresAt) }) : null
    ]));
  }
  if (s.status === "uncertain") {
    var resolve = async function (happened) {
      try { await jvApi("/api/v1/jarvis/jobs/" + encodeURIComponent(jobId) + "/resolve", "POST", { stepId: s.id, happened: happened }); await jvLoadJobs(); }
      catch (err) { jvErr(err); }
    };
    card.appendChild(jvEl("span", { text: "Jarvis can't tell whether this happened. Check, then tell it:" }));
    card.appendChild(jvEl("div", { class: "jv-actions" }, [
      jvEl("button", { class: "btn btn-sm", type: "button", text: "It happened", onclick: function () { resolve(true); } }),
      jvEl("button", { class: "btn btn-sm", type: "button", text: "It did not happen", onclick: function () { resolve(false); } })
    ]));
  }
  return card;
}

// ---- memory ----
async function jvLoadMemory(query) {
  var url = "/api/v1/jarvis/memory" + (query ? "?q=" + encodeURIComponent(query) : "");
  var list = (await jvApi(url)).memories;
  jvRows(document.getElementById("jv-mem-tbody"), 4, list.map(function (m) {
    return jvEl("tr", null, [
      jvEl("td", null, [jvEl("div", { class: "flow-row-primary", text: m.content }), jvEl("div", { class: "flow-row-sub", text: m.category + (m.entity ? " · " + m.entity : "") + " · from " + m.source.kind })]),
      jvEl("td", null, [jvTag(m.status), jvEl("div", { class: "flow-row-sub tabular", text: Math.round(m.confidence * 100) + "%" })]),
      jvEl("td", { class: "tabular", text: jvTime(m.updatedAt) }),
      jvEl("td", null, [jvEl("div", { class: "jv-actions" }, [
        jvEl("button", { class: "btn btn-sm", type: "button", text: "History", onclick: function () { void jvMemHistory(m.id); } }),
        jvEl("button", { class: "btn btn-sm", type: "button", text: "Edit", onclick: async function () {
          var c = prompt("Correct this memory", m.content);
          if (!c || c === m.content) return;
          try { await jvApi("/api/v1/jarvis/memory/" + encodeURIComponent(m.id), "PATCH", { content: c }); await jvLoadMemory(); } catch (err) { jvErr(err); }
        } }),
        jvEl("button", { class: "btn btn-sm btn-danger", type: "button", text: "Forget", onclick: async function () {
          if (!confirm("Forget this memory and every earlier version of it?")) return;
          try { await jvApi("/api/v1/jarvis/memory/" + encodeURIComponent(m.id), "DELETE"); await jvLoadMemory(); } catch (err) { jvErr(err); }
        } })
      ])])
    ]);
  }), query ? "Nothing stored matches." : "Nothing remembered yet.");
  await jvLoadDreaming();
}
async function jvMemHistory(id) {
  try {
    var data = await jvApi("/api/v1/jarvis/memory/" + encodeURIComponent(id));
    var lines = data.previousVersions.map(function (v) { return jvTime(v.updatedAt) + " (" + v.status + "): " + v.content; });
    alert(lines.length ? "Earlier versions:\n\n" + lines.join("\n") : "This memory has no earlier versions.");
  } catch (err) { jvErr(err); }
}
async function jvLoadDreaming() {
  var status = document.getElementById("jv-dream-status");
  var toggle = document.getElementById("jv-dream-toggle");
  var box = document.getElementById("jv-proposals");
  var d;
  try { d = (await jvApi("/api/v1/jarvis/dreaming")).dreaming; }
  catch (err) { if (err && err.status === 404) { status.textContent = "Not available on this server."; toggle.disabled = true; return; } throw err; }
  toggle.checked = d.enabled;
  status.textContent = d.runsToday + " of " + d.runsPerDay + " runs today" + (d.lastRunAt ? " · last " + jvTime(d.lastRunAt) : "");
  var proposals = (await jvApi("/api/v1/jarvis/memory/proposals")).proposals;
  jvClear(box);
  if (!proposals.length) { box.appendChild(jvEl("p", { class: "field-help", text: "No proposals waiting." })); return; }
  box.appendChild(jvEl("h3", { class: "jv-h3", text: "Waiting for you" }));
  var labels = { add: "Add", correct: "Correct", merge: "Merge" };
  for (var p of proposals) {
    (function (p) {
      var decide = async function (verb) {
        try {
          var r = await jvApi("/api/v1/jarvis/memory/proposals/" + encodeURIComponent(p.id) + "/" + verb, "POST");
          if (r.state === "stale") showError("That memory changed since Jarvis proposed this, so it was not applied.");
          await jvLoadMemory();
          void jvLoadCounts();
        } catch (err) { jvErr(err); }
      };
      box.appendChild(jvEl("div", { class: "jv-step is-waiting" }, [
        jvEl("div", { class: "jv-actions" }, [jvTag(labels[p.kind] || p.kind), p.category ? jvEl("span", { class: "field-help", text: p.category }) : null]),
        jvEl("span", { text: p.content }),
        jvEl("span", { class: "field-help", text: p.reason + (p.memoryIds.length ? " (memories: " + p.memoryIds.length + ")" : "") }),
        jvEl("div", { class: "jv-actions" }, [
          jvEl("button", { class: "btn btn-white btn-sm", type: "button", text: "Accept", onclick: function () { decide("accept"); } }),
          jvEl("button", { class: "btn btn-sm", type: "button", text: "Reject", onclick: function () { decide("reject"); } })
        ])
      ]));
    })(p);
  }
}

// ---- skills ----
async function jvLoadSkills() {
  var skills = (await jvApi("/api/v1/jarvis/skills")).skills;
  jvRows(document.getElementById("jv-skills-tbody"), 3, skills.map(function (s) {
    return jvEl("tr", s.name === jvSelectedSkill ? { class: "is-selected" } : null, [
      jvEl("td", null, [jvEl("button", { class: "jv-row-btn", type: "button", text: s.name, onclick: function () { jvSelectedSkill = s.name; void jvLoadSkills(); } }), jvEl("div", { class: "flow-row-sub", text: s.description })]),
      jvEl("td", { class: "tabular", text: s.activeVersion ? "v" + s.activeVersion : "none" }),
      jvEl("td", null, s.latestVersion ? [jvEl("span", { class: "tabular", text: "v" + s.latestVersion + " " }), jvTag(s.latestStatus)] : [])
    ]);
  }), "No skills yet. Turn a finished Job into one from Jobs.");
  if (jvSelectedSkill) await jvShowSkill(jvSelectedSkill);
}
async function jvShowSkill(name) {
  var box = document.getElementById("jv-skill-detail");
  var data = await jvApi("/api/v1/jarvis/skills/" + encodeURIComponent(name));
  jvClear(box);
  box.appendChild(jvEl("h3", { class: "jv-h3", text: data.name }));
  box.appendChild(jvEl("span", { class: "field-help", text: data.description }));
  var base = "/api/v1/jarvis/skills/" + encodeURIComponent(name);
  for (var v of data.versions) {
    (function (v) {
      var run = async function (url, body, done) {
        try { await jvApi(url, "POST", body); showSuccess(done); await jvLoadSkills(); } catch (err) { jvErr(err); }
      };
      var buttons = [];
      if (v.status === "draft" || v.status === "tested") buttons.push(jvEl("button", { class: "btn btn-sm", type: "button", text: "Test (dry run)", onclick: function () { run(base + "/versions/" + v.version + "/test", undefined, "Test started; its Job shows in Jobs."); } }));
      if (v.status === "tested") buttons.push(jvEl("button", { class: "btn btn-white btn-sm", type: "button", text: "Approve", onclick: function () { run(base + "/versions/" + v.version + "/approve", undefined, "Version approved."); } }));
      if (v.status === "approved" && v.version !== data.activeVersion) buttons.push(jvEl("button", { class: "btn btn-sm", type: "button", text: "Make active", onclick: function () { run(base + "/activate", { version: v.version }, "Active version changed."); } }));
      box.appendChild(jvEl("div", { class: "jv-step" }, [
        jvEl("div", { class: "jv-actions" }, [jvEl("strong", { text: "v" + v.version }), jvTag(v.status), v.version === data.activeVersion ? jvTag("active") : null]),
        jvEl("span", { class: "field-help", text: "Tools: " + v.tools.join(", ") }),
        jvEl("pre", { text: v.instructions }),
        v.testReport ? jvEl("pre", { text: typeof v.testReport === "string" ? v.testReport : JSON.stringify(v.testReport, null, 2) }) : null,
        buttons.length ? jvEl("div", { class: "jv-actions" }, buttons) : null
      ]));
    })(v);
  }
}

// ---- activity and permissions ----
async function jvLoadActivity() {
  var list = (await jvApi("/api/v1/jarvis/activity?limit=200")).activity;
  jvRows(document.getElementById("jv-activity-tbody"), 4, list.map(function (a) {
    var detail = a.detail ? JSON.stringify(a.detail) : "";
    return jvEl("tr", null, [
      jvEl("td", { class: "tabular", text: jvTime(a.createdAt) }),
      jvEl("td", { text: a.event.replace(/_/g, " ") }),
      jvEl("td", { text: a.toolId || "" }),
      jvEl("td", { class: "flow-row-sub", text: detail.length > 160 ? detail.slice(0, 157) + "..." : detail })
    ]);
  }), "Nothing yet.");
}
var JV_LEVELS = ["0 · off", "1 · observe", "2 · prepare", "3 · ask each time", "4 · act on its own"];
async function jvLoadPermissions() {
  var list = (await jvApi("/api/v1/jarvis/permissions")).permissions;
  jvRows(document.getElementById("jv-perm-tbody"), 2, list.map(function (p) {
    var sel = jvEl("select", { class: "field-input jv-select", "aria-label": "Level for " + p.scope });
    JV_LEVELS.forEach(function (label, i) { var o = jvEl("option", { value: String(i), text: label }); if (i === p.level) o.selected = true; sel.appendChild(o); });
    sel.addEventListener("change", async function () {
      try { await jvApi("/api/v1/jarvis/permissions/" + encodeURIComponent(p.scope), "PUT", { level: Number(sel.value) }); showSuccess(p.scope + " set to " + JV_LEVELS[Number(sel.value)] + "."); }
      catch (err) { jvErr(err); await jvLoadPermissions(); }
    });
    return jvEl("tr", null, [jvEl("td", null, [jvEl("div", { class: "flow-row-primary", text: p.scope }), p.isDefault ? jvEl("div", { class: "flow-row-sub", text: "default" }) : null]), jvEl("td", null, [sel])]);
  }), "No scopes.");
}

// live: a jarvis.* event refreshes what is on screen (coalesced), and the counts wherever the owner is
function onJarvisEvent(msg) {
  if (jvRefreshTimer) return;
  jvRefreshTimer = setTimeout(function () {
    jvRefreshTimer = null;
    jvCountsAt = 0;
    if (activeView === "jarvis") void loadJarvisData(); else void jvLoadCounts();
  }, 400);
}

(function wireJarvis() {
  for (var b of document.querySelectorAll("[data-jtab]")) b.addEventListener("click", function (e) { jvSetTab(e.currentTarget.getAttribute("data-jtab")); });
  var form = document.getElementById("jv-chat-form");
  var input = document.getElementById("jv-chat-input");
  form.addEventListener("submit", function (e) { e.preventDefault(); var t = input.value.trim(); if (!t) return; input.value = ""; void jvAsk(t); });
  input.addEventListener("keydown", function (e) { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } });
  document.getElementById("jv-do-btn").addEventListener("click", function () { var t = input.value.trim(); if (!t) return; input.value = ""; void jvDo(t); });
  document.getElementById("jv-conv-select").addEventListener("change", function (e) { void jvOpenConversation(e.target.value).catch(jvErr); });
  document.getElementById("jv-stop-btn").addEventListener("click", async function () {
    if (!confirm("Stop every running Jarvis Job and end any keyboard or mouse control now?")) return;
    try { var r = await jvApi("/api/v1/jarvis/stop", "POST"); showSuccess("Stopped " + r.cancelled + " Job(s)."); await loadJarvisData(); } catch (err) { jvErr(err); }
  });
  document.getElementById("jv-mem-add").addEventListener("submit", async function (e) {
    e.preventDefault();
    var c = document.getElementById("jv-mem-content");
    try { await jvApi("/api/v1/jarvis/memory", "POST", { content: c.value.trim(), category: document.getElementById("jv-mem-category").value }); c.value = ""; await jvLoadMemory(); } catch (err) { jvErr(err); }
  });
  document.getElementById("jv-mem-search").addEventListener("submit", function (e) { e.preventDefault(); void jvLoadMemory(document.getElementById("jv-mem-q").value.trim()).catch(jvErr); });
  document.getElementById("jv-dream-toggle").addEventListener("change", async function (e) {
    try { await jvApi("/api/v1/jarvis/dreaming", "PUT", { enabled: e.target.checked }); await jvLoadDreaming(); } catch (err) { e.target.checked = !e.target.checked; jvErr(err); }
  });
  document.getElementById("jv-dream-run").addEventListener("click", async function () {
    try {
      var r = (await jvApi("/api/v1/jarvis/dreaming/run", "POST")).outcome;
      showSuccess(r.ran ? (r.error ? "Dreaming failed: " + r.error : "Read " + r.messages + " message(s): saved " + r.saved + ", proposed " + r.proposed + ".") : "Nothing new to read.");
      await jvLoadMemory();
    } catch (err) { jvErr(err); }
  });
})();
`;
