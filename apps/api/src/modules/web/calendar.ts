// The Calendar view in the web console: the next 30 days from Nexus's own copy, adding and deleting events, and the
// Google Calendar link. Appended to the console's module like jarvis.ts; server text goes in with textContent only.

export const CALENDAR_RAIL_BUTTON = `
          <button class="rail-item" type="button" data-view="calendar">
            <svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2v4" /> <path d="M16 2v4" /> <rect width="18" height="18" x="3" y="4" rx="2" /> <path d="M3 10h18" /></svg>
            <span>Calendar</span>
          </button>`;

export const CALENDAR_VIEW_HTML = `
          <div id="view-calendar" class="console-view hidden">
            <section class="flow-table-card">
              <div class="flow-table-header">
                <div>
                  <h2 class="flow-table-title">Google Calendar</h2>
                  <span id="cal-google-status" class="field-help">Loading...</span>
                </div>
                <div class="action-row">
                  <button id="cal-sync-btn" class="btn btn-sm hidden" type="button">Sync now</button>
                  <button id="cal-connect-btn" class="btn btn-sm btn-white hidden" type="button">Connect Google Calendar</button>
                  <button id="cal-disconnect-btn" class="btn btn-sm btn-danger hidden" type="button">Disconnect</button>
                </div>
              </div>
            </section>

            <section class="flow-table-card">
              <div class="flow-table-header"><div>
                <h2 class="flow-table-title">Add an event</h2>
                <span class="field-help">Saved on the Nexus server first, then sent to Google when it is connected.</span>
              </div></div>
              <form id="cal-form" class="cal-form">
                <label class="cal-field cal-wide"><span>Title</span><input id="cal-title" class="field-input" maxlength="200" required></label>
                <label class="cal-field"><span>Date</span><input id="cal-date" class="field-input" type="date" required></label>
                <label class="cal-field cal-check"><input id="cal-allday" type="checkbox"> <span>All day</span></label>
                <label class="cal-field cal-timed"><span>Starts</span><input id="cal-start" class="field-input" type="time" value="09:00"></label>
                <label class="cal-field cal-timed"><span>Ends</span><input id="cal-end" class="field-input" type="time" value="10:00"></label>
                <label class="cal-field cal-allday-only hidden"><span>Last day</span><input id="cal-last" class="field-input" type="date"></label>
                <label class="cal-field cal-wide"><span>Location (optional)</span><input id="cal-location" class="field-input" maxlength="200"></label>
                <button class="btn btn-white" type="submit">Add event</button>
              </form>
            </section>

            <section class="flow-table-card">
              <div class="flow-table-header"><div>
                <h2 class="flow-table-title">Next 30 days</h2>
                <span class="field-help">Times are in this browser's time zone.</span>
              </div></div>
              <div id="cal-agenda" class="cal-agenda" aria-live="polite"></div>
            </section>
          </div>`;

export const CALENDAR_CSS = `
.cal-form { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-end; padding: 16px; }
.cal-field { display: flex; flex-direction: column; gap: 4px; font-size: 13px; }
.cal-wide { flex: 1 1 240px; }
.cal-check { flex-direction: row; align-items: center; gap: 8px; min-height: 40px; }
.cal-agenda { padding: 8px 16px 16px; }
.cal-day { margin: 16px 0 6px; font-size: 13px; font-weight: 600; opacity: 0.75; }
.cal-event { display: flex; align-items: center; gap: 12px; padding: 8px 0; border-top: 1px solid rgba(127, 127, 127, 0.18); }
.cal-when { flex: 0 0 120px; font-variant-numeric: tabular-nums; font-size: 13px; }
.cal-what { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
.cal-meta { display: block; font-size: 12px; opacity: 0.7; }
`;

export const CALENDAR_JS = String.raw`

// ---- Calendar ----
VIEW_TITLES.calendar = "Calendar";

function calEl(tag, cls, text) {
  var el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}
function calYmd(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
function calAddDays(ymd, n) { var d = new Date(ymd + "T12:00:00"); d.setDate(d.getDate() + n); return calYmd(d); }
function calErr(err) { if (!err || err.status !== 401) showError(err instanceof Error ? err.message : "Calendar request failed."); }

function calConsumeOAuthResult() {
  var params = new URLSearchParams(window.location.search);
  var outcome = params.get("calendar");
  if (!outcome) return;
  if (outcome === "connected") showSuccess("Google Calendar connected. The first sync is running.");
  else if (outcome === "cancelled") showError("Google Calendar was not connected: sign-in was cancelled.");
  else if (outcome === "expired") showError("The Google sign-in took too long. Try again.");
  else showError("Google Calendar could not be connected. Try again.");
  params.delete("calendar");
  history.replaceState(null, "", window.location.pathname + (params.toString() ? "?" + params.toString() : ""));
}

async function loadCalendarData() {
  calConsumeOAuthResult();
  var status = await apiJson("/api/v1/calendar");
  var g = status.google;
  var statusEl = document.getElementById("cal-google-status");
  if (g) {
    statusEl.textContent = g.email + " · " + (g.status === "error" ? "not syncing: " + (g.lastError || "sync failed") : g.lastSyncedAt ? "last synced " + new Date(g.lastSyncedAt).toLocaleString() : "first sync pending");
  } else {
    statusEl.textContent = status.googleAvailable ? "Not connected. Your events are kept on the Nexus server." : "Google sign-in is not set up on this server. Your events are kept on the Nexus server.";
  }
  document.getElementById("cal-sync-btn").classList.toggle("hidden", !g);
  document.getElementById("cal-disconnect-btn").classList.toggle("hidden", !g);
  document.getElementById("cal-connect-btn").classList.toggle("hidden", !!g || !status.googleAvailable);

  var today = calYmd(new Date());
  var from = new Date(today + "T00:00:00");
  var to = new Date(calAddDays(today, 30) + "T00:00:00");
  var data = await apiJson("/api/v1/calendar/events?from=" + encodeURIComponent(from.toISOString()) + "&to=" + encodeURIComponent(to.toISOString()));
  var days = {};
  for (var e of data.events) {
    if (e.allDay && e.end <= today) continue; // the server pads all-day ranges by a day; this one ended yesterday
    // all-day events are dates; a timed event goes under its local start day (or today when it started earlier)
    var day = e.allDay ? (e.start < today ? today : e.start) : calYmd(new Date(e.start) < from ? from : new Date(e.start));
    if (day >= calAddDays(today, 30)) continue;
    (days[day] = days[day] || []).push(e);
  }
  var agenda = document.getElementById("cal-agenda");
  while (agenda.firstChild) agenda.removeChild(agenda.firstChild);
  var keys = Object.keys(days).sort();
  if (!keys.length) { agenda.appendChild(calEl("p", "field-help", "Nothing in the next 30 days.")); return; }
  for (var k of keys) {
    agenda.appendChild(calEl("h3", "cal-day", new Date(k + "T12:00:00").toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })));
    for (var ev of days[k]) agenda.appendChild(calRow(ev));
  }
}

function calRow(e) {
  var row = calEl("div", "cal-event");
  var when;
  if (e.allDay) {
    var last = calAddDays(e.end, -1);
    when = last === e.start ? "All day" : "Until " + new Date(last + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });
  } else {
    var t = { hour: "numeric", minute: "2-digit" };
    when = new Date(e.start).toLocaleTimeString(undefined, t) + " – " + new Date(e.end).toLocaleTimeString(undefined, t);
  }
  row.appendChild(calEl("span", "cal-when", when));
  var what = calEl("span", "cal-what", e.title);
  var meta = [e.location, e.source === "google" ? "Google" : "Nexus only", e.pending ? "waiting to sync" : null].filter(Boolean).join(" · ");
  what.appendChild(calEl("span", "cal-meta", meta));
  row.appendChild(what);
  var del = calEl("button", "btn btn-sm", "Delete");
  del.type = "button";
  del.setAttribute("aria-label", "Delete " + e.title);
  del.addEventListener("click", async function () {
    if (!confirm("Delete \"" + e.title + "\"" + (e.source === "google" ? " here and in Google Calendar?" : "?"))) return;
    try { await apiJson("/api/v1/calendar/events/" + encodeURIComponent(e.id), { method: "DELETE" }); await loadCalendarData(); }
    catch (err) { calErr(err); }
  });
  row.appendChild(del);
  return row;
}

document.getElementById("cal-date").value = calYmd(new Date());
document.getElementById("cal-allday").addEventListener("change", function (ev) {
  var allDay = ev.target.checked;
  for (var el of document.querySelectorAll(".cal-timed")) el.classList.toggle("hidden", allDay);
  document.querySelector(".cal-allday-only").classList.toggle("hidden", !allDay);
});

document.getElementById("cal-form").addEventListener("submit", async function (ev) {
  ev.preventDefault();
  var date = document.getElementById("cal-date").value;
  var allDay = document.getElementById("cal-allday").checked;
  var body = { title: document.getElementById("cal-title").value, allDay: allDay, location: document.getElementById("cal-location").value };
  if (allDay) {
    var last = document.getElementById("cal-last").value || date;
    if (last < date) { showError("The last day is before the first."); return; }
    body.start = date;
    body.end = calAddDays(last, 1);
  } else {
    var s = new Date(date + "T" + document.getElementById("cal-start").value);
    var en = new Date(date + "T" + document.getElementById("cal-end").value);
    if (en <= s) en.setDate(en.getDate() + 1); // ends after midnight
    body.start = s.toISOString();
    body.end = en.toISOString();
  }
  try {
    await apiJson("/api/v1/calendar/events", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    document.getElementById("cal-title").value = "";
    document.getElementById("cal-location").value = "";
    showSuccess("Event added.");
    await loadCalendarData();
  } catch (err) { calErr(err); }
});

document.getElementById("cal-sync-btn").addEventListener("click", async function () {
  try {
    var r = await apiJson("/api/v1/calendar/sync", { method: "POST" });
    if (r.outcome === "synced") showSuccess("Calendar synced.");
    else if (r.outcome === "busy") showSuccess("A sync is already running.");
    await loadCalendarData();
  } catch (err) { calErr(err); }
});
document.getElementById("cal-connect-btn").addEventListener("click", async function () {
  try { window.location.href = (await apiJson("/api/v1/calendar/google/start", { method: "POST" })).authorizationUrl; }
  catch (err) { calErr(err); }
});
document.getElementById("cal-disconnect-btn").addEventListener("click", async function () {
  if (!confirm("Disconnect Google Calendar? Your events stay in Nexus; new changes stop going to Google.")) return;
  try { await apiJson("/api/v1/calendar/google", { method: "DELETE" }); showSuccess("Google Calendar disconnected."); await loadCalendarData(); }
  catch (err) { calErr(err); }
});
`;
