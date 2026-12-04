// UCAN with UCLAN Super League Predictions Table 2027
// Plain JavaScript, no build step. Talks to Supabase only through the
// locked-down functions in supabase/schema.sql.

const CFG = window.APP_CONFIG || {};
const $ = (id) => document.getElementById(id);
const state = { token: localStorage.getItem("slp_token"), me: null, fixtures: [], round: null };

// Club badges. Each club shows its official badge, loaded from the Super
// League website by its image id. To host a badge yourself instead, drop a
// PNG into assets/logos/<slug>.png (for example assets/logos/wigan-warriors.png)
// and add the slug to LOCAL_LOGOS. If a badge cannot load, the club's
// initials in its colours show instead.
const LOCAL_LOGOS = new Set([
  // "wigan-warriors",
]);
const LOGO_BASE = "https://www.superleague.co.uk/addons/rugbyleague/frontend/_img/";
const CLUBS = {
  "Bradford Bulls": ["BRA", "#c8102e", "#ffb81c", 33440, "Bulls"],
  "Castleford Tigers": ["CAS", "#f7a800", "#000000", 33448, "Tigers"],
  "Catalans Dragons": ["CAT", "#e2001a", "#ffd200", 49006, "Dragons"],
  "Huddersfield Giants": ["HUD", "#7a1f3d", "#f2a900", 33466, "Giants"],
  "Hull FC": ["HFC", "#000000", "#ffffff", 33467, "Hull FC"],
  "Hull KR": ["HKR", "#e30613", "#ffffff", 33512, "Robins"],
  "Leeds Rhinos": ["LEE", "#1d3a8a", "#f7c200", 33476, "Rhinos"],
  "Leigh Leopards": ["LEI", "#e4002b", "#ffffff", 5, "Leopards"],
  "London Broncos": ["LON", "#002f6c", "#e4002b", 33479, "Broncos"],
  "St Helens": ["STH", "#ffffff", "#e30613", 33498, "Saints"],
  "Toulouse Olympique XIII": ["TOU", "#6a2c91", "#ffffff", 116, "Toulouse"],
  "Wakefield Trinity": ["WAK", "#0055a4", "#e30613", 33502, "Trinity"],
  "Warrington Wolves": ["WAR", "#003a8c", "#ffcc00", 33503, "Wolves"],
  "Wigan Warriors": ["WIG", "#c8102e", "#ffffff", 33507, "Warriors"],
  "York RLFC": ["YOR", "#000000", "#d4af37", 17, "York"],
};

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const ROUND_NAMES = { 30: "Play-offs: Eliminators", 31: "Play-offs: Semi-finals", 32: "Grand Final" };
const roundName = (r) => ROUND_NAMES[r] || `Round ${r}`;

function badge(team, size = "") {
  if (team === "TBC") return `<span class="badge ${size}" title="To be confirmed"><span class="badge-fallback tbc">?</span></span>`;
  const [abbr, bg, fg, id] = CLUBS[team] || [team.slice(0, 3).toUpperCase(), "#555", "#fff"];
  const src = LOCAL_LOGOS.has(slug(team)) ? `assets/logos/${slug(team)}.png` : id ? `${LOGO_BASE}${id}_full.png` : "";
  const img = src ? `<img src="${src}" alt="" loading="lazy" onerror="this.remove()">` : "";
  return `<span class="badge ${size}" title="${esc(team)}"><span class="badge-fallback" style="background:${bg};color:${fg}">${abbr}</span>${img}</span>`;
}

// Short club name for tight spaces on phones.
const nick = (team) => (CLUBS[team] ? CLUBS[team][4] : team);

// Coloured monogram for each player's team in the table.
const AVATAR_COLOURS = ["#ce1124", "#002654", "#f5c400", "#1f7a3a", "#7a1f3d", "#0055a4", "#e86a10", "#5b2c91"];
function avatar(name) {
  const words = String(name).trim().split(/\s+/);
  const initials = (words.length > 1 ? words[0][0] + words[1][0] : String(name).slice(0, 2)).toUpperCase();
  let h = 0;
  for (const c of String(name)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const bg = AVATAR_COLOURS[h % AVATAR_COLOURS.length];
  return `<span class="avatar" style="background:${bg};color:${bg === "#f5c400" ? "#12123a" : "#fff"}">${esc(initials)}</span>`;
}

const ukDate = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", weekday: "short", day: "numeric", month: "short" });
const ukDayTime = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
function countdown(ms) {
  const m = Math.floor(ms / 60000), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m % 60}m` : `${Math.max(m % 60, 1)}m`;
}
const ukTime = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" });

function toast(msg, isError = false) {
  const t = $("toast");
  t.textContent = msg;
  t.className = isError ? "error" : "ok";
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 3500);
}

async function rpc(fn, args = {}) {
  if (!CFG.SUPABASE_URL || CFG.SUPABASE_URL.includes("YOUR-PROJECT")) {
    throw new Error("Supabase is not set up yet: fill in config.js");
  }
  const res = await fetch(`${CFG.SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: CFG.SUPABASE_ANON_KEY,
      Authorization: `Bearer ${CFG.SUPABASE_ANON_KEY}`,
    },
    body: JSON.stringify(args),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const msg = (data && (data.message || data.hint)) || `Error ${res.status}`;
    if (/Session expired/.test(msg)) logout(true);
    throw new Error(msg);
  }
  return data;
}

// ------------------------------------------------------------ views

function show(view) {
  for (const v of ["login", "setup", "teamname", "predictions", "table", "admin"]) {
    $(`view-${v}`).hidden = v !== view;
  }
  document.querySelectorAll("#nav [data-view]").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  if (view === "predictions") loadFixtures();
  if (view === "table") loadTable();
  if (view === "admin") loadAdmin();
}

async function start() {
  if (!state.token) {
    try {
      if (await rpc("setup_needed")) return show("setup");
    } catch (e) {
      toast(e.message, true);
    }
    return show("login");
  }
  try {
    state.me = await rpc("get_me", { p_token: state.token });
  } catch (e) {
    return logout(true);
  }
  $("nav").hidden = false;
  $("nav-admin").hidden = !state.me.is_admin;
  $("whoami").innerHTML = state.me.team_name
    ? esc(state.me.team_name)
    : state.me.team_name_open
      ? `${esc(state.me.name)} <button class="link" id="set-team">Set team name</button>`
      : esc(state.me.name);
  const st = $("set-team");
  if (st) st.onclick = () => show("teamname");
  if (state.me.team_name_open && !sessionStorage.getItem("slp_team_later")) return show("teamname");
  show("predictions");
}

function logout(silent) {
  if (state.token && !silent) rpc("logout", { p_token: state.token }).catch(() => {});
  localStorage.removeItem("slp_token");
  state.token = null;
  state.me = null;
  $("nav").hidden = true;
  show("login");
}

// ------------------------------------------------------------ predictions

function roundsOf(fixtures) {
  return [...new Set(fixtures.map((f) => f.round))].sort((a, b) => a - b);
}

function defaultRound(fixtures) {
  const next = fixtures.find((f) => !f.locked);
  return next ? next.round : fixtures.length ? fixtures[fixtures.length - 1].round : 1;
}

function fillRoundSelect(sel, rounds, current) {
  sel.innerHTML = rounds.map((r) => `<option value="${r}" ${r === current ? "selected" : ""}>${roundName(r)}</option>`).join("");
}

async function loadFixtures() {
  try {
    state.fixtures = await rpc("get_my_fixtures", { p_token: state.token });
  } catch (e) {
    return toast(e.message, true);
  }
  if (state.round == null) state.round = defaultRound(state.fixtures);
  fillRoundSelect($("round-select"), roundsOf(state.fixtures), state.round);
  renderFixtures();
}

function renderFixtures() {
  const list = state.fixtures.filter((f) => f.round === state.round);
  const total = list.reduce((n, f) => n + (f.points || 0), 0);
  const played = list.some((f) => f.home_score != null);
  const done = list.filter((f) => f.pred_home != null).length;
  const open = list.filter((f) => !f.locked).length;
  const first = list[0];
  let lockLine = "";
  if (first && first.round_lock_at) {
    const lockAt = new Date(first.round_lock_at);
    const reopened = first.reopened_until ? new Date(first.reopened_until) : null;
    if (reopened) lockLine = `<div class="lock-line reopened">Reopened by the admin until ${ukDayTime.format(reopened)}</div>`;
    else if (Date.now() < lockAt) lockLine = `<div class="lock-line">Round locks <b>${ukDayTime.format(lockAt)}</b> UK time &middot; <span class="cd">${countdown(lockAt - Date.now())} to go</span></div>`;
    else lockLine = `<div class="lock-line closed">Round locked at ${ukDayTime.format(lockAt)}</div>`;
  }
  const canEnter = list.some((f) => !f.locked && !f.teams_tbc);
  $("fixture-list").innerHTML =
    `<div class="round-summary">
      <div><span class="rs-label">${state.round >= 30 ? "Stage" : "Round"}</span><span class="rs-value${state.round >= 30 ? " rs-small" : ""}">${state.round >= 30 ? esc(roundName(state.round).replace("Play-offs: ", "")) : state.round}</span></div>
      <div><span class="rs-label">Predicted</span><span class="rs-value">${done}/${list.length}</span></div>
      <div><span class="rs-label">${played ? "Your points" : "Still open"}</span><span class="rs-value gold">${played ? total : open}</span></div>
    </div>${lockLine}` +
    (canEnter ? `<button type="button" class="wizard-start" id="wizard-start">Enter predictions one game at a time</button>` : "") +
    list
      .map((f) => {
        const ko = new Date(f.kickoff);
        const when = `${ukDate.format(ko)} &middot; ${f.time_confirmed ? ukTime.format(ko) : "time TBC"}`;
        const hasPred = f.pred_home != null;
        let middle, foot;
        if (!f.locked && f.teams_tbc) {
          middle = `<div class="ft">Teams to be confirmed</div>`;
          foot = "";
        } else if (!f.locked) {
          middle = `<div class="pred">
              <input type="number" min="0" max="150" name="h" value="${hasPred ? f.pred_home : ""}" aria-label="${esc(f.home_team)} score" placeholder="-" required>
              <span class="dash">v</span>
              <input type="number" min="0" max="150" name="a" value="${hasPred ? f.pred_away : ""}" aria-label="${esc(f.away_team)} score" placeholder="-" required>
            </div>`;
          foot = `<button type="submit" class="save">${hasPred ? "Update prediction" : "Save prediction"}</button>`;
        } else {
          middle = f.home_score != null
            ? `<div class="scoreline"><span>${f.home_score}</span><span>${f.away_score}</span></div><div class="ft">Full time</div>`
            : `<div class="scoreline pending"><span>-</span><span>-</span></div><div class="ft">Awaiting result</div>`;
          const mine = hasPred ? `Your prediction <b>${f.pred_home}-${f.pred_away}</b>` : `<span class="muted">No prediction</span>`;
          const pts = f.points != null ? `<span class="pts pts-${f.points}">${f.points} pts</span>` : "";
          foot = `<div class="locked">${mine}${pts}</div>`;
        }
        return `<form class="fixture${f.locked ? " is-locked" : ""}${hasPred ? " has-pred" : ""}" data-id="${f.id}">
            <div class="when"><span>${when}</span>${f.locked ? '<span class="lock">Locked</span>' : hasPred ? '<span class="tick">Saved</span>' : ""}<span class="venue">${esc(f.venue || "")}</span></div>
            <div class="matchup">
              <div class="side home">${badge(f.home_team, "lg")}<span class="name"><span class="full">${f.home_team === "TBC" ? "To be confirmed" : esc(f.home_team)}</span><span class="short">${esc(nick(f.home_team))}</span></span></div>
              <div class="middle">${middle}</div>
              <div class="side away">${badge(f.away_team, "lg")}<span class="name"><span class="full">${f.away_team === "TBC" ? "To be confirmed" : esc(f.away_team)}</span><span class="short">${esc(nick(f.away_team))}</span></span></div>
            </div>
            <div class="foot">${foot}</div>
          </form>`;
      })
      .join("");
}

$("fixture-list").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  const h = parseInt(form.h.value, 10);
  const a = parseInt(form.a.value, 10);
  if (h === a) return toast("No draws: pick a winner (golden point)", true);
  try {
    await rpc("save_prediction", { p_token: state.token, p_fixture_id: Number(form.dataset.id), p_home: h, p_away: a });
    toast("Prediction saved");
    loadFixtures();
  } catch (err) {
    toast(err.message, true);
  }
});

// ------------------------------------------------------------ one game at a time, with number pad

const wz = { games: [], i: 0, h: "", a: "", side: "h" };

function openWizard(startId) {
  wz.games = state.fixtures.filter((f) => f.round === state.round && !f.locked && !f.teams_tbc);
  if (!wz.games.length) return;
  const firstEmpty = wz.games.findIndex((f) => f.pred_home == null);
  wz.i = startId != null ? Math.max(0, wz.games.findIndex((f) => f.id === startId)) : Math.max(0, firstEmpty);
  loadWizardGame();
  $("wizard").hidden = false;
  document.body.classList.add("no-scroll");
}

function closeWizard() {
  $("wizard").hidden = true;
  document.body.classList.remove("no-scroll");
  loadFixtures();
}

function loadWizardGame() {
  const f = wz.games[wz.i];
  wz.h = f.pred_home != null ? String(f.pred_home) : "";
  wz.a = f.pred_away != null ? String(f.pred_away) : "";
  wz.side = "h";
  const ko = new Date(f.kickoff);
  $("wz-round").textContent = roundName(f.round);
  $("wz-count").textContent = `Game ${wz.i + 1} of ${wz.games.length}`;
  $("wz-when").innerHTML = `${ukDate.format(ko)} &middot; ${f.time_confirmed ? ukTime.format(ko) : "time TBC"}${f.venue ? ` &middot; ${esc(f.venue)}` : ""}`;
  $("wz-hbadge").innerHTML = badge(f.home_team, "xl");
  $("wz-abadge").innerHTML = badge(f.away_team, "xl");
  $("wz-hname").textContent = f.home_team;
  $("wz-aname").textContent = f.away_team;
  $("wz-dots").innerHTML = wz.games
    .map((g, j) => `<span class="${j === wz.i ? "now" : g.pred_home != null ? "done" : ""}"></span>`)
    .join("");
  paintWizard();
}

function paintWizard() {
  const f = wz.games[wz.i];
  $("wz-h").textContent = wz.h === "" ? "-" : wz.h;
  $("wz-a").textContent = wz.a === "" ? "-" : wz.a;
  document.querySelectorAll(".wz-side").forEach((b) => b.classList.toggle("active", b.dataset.side === wz.side));
  const both = wz.h !== "" && wz.a !== "";
  const draw = both && Number(wz.h) === Number(wz.a);
  const team = wz.side === "h" ? f.home_team : f.away_team;
  $("wz-hint").className = "wz-hint" + (draw ? " warn" : "");
  $("wz-hint").textContent = draw ? "No draws: golden point, so pick a winner" : both ? "Happy with that? Save it" : `Tap in the ${nick(team)} score`;
  const last = wz.i === wz.games.length - 1;
  $("wz-next").textContent = !both ? (wz.side === "h" ? "Next: " + nick(f.away_team) + " score" : "Next") : last ? "Save and finish" : "Save and next game";
  $("wz-next").disabled = draw || (both ? false : (wz.side === "h" ? wz.h === "" : wz.a === ""));
  $("wz-prev").disabled = wz.i === 0 && wz.side === "h";
}

function wizardKey(k) {
  const cur = wz[wz.side];
  if (k === "clear") wz[wz.side] = "";
  else if (k === "back") wz[wz.side] = cur.slice(0, -1);
  else {
    const next = (cur === "0" ? "" : cur) + k;
    if (Number(next) <= 150) wz[wz.side] = next;
  }
  paintWizard();
}

async function wizardNext() {
  if (wz.h === "" || wz.a === "") {
    wz.side = wz.h === "" ? "h" : "a";
    paintWizard();
    return;
  }
  const f = wz.games[wz.i];
  const h = Number(wz.h), a = Number(wz.a);
  if (h === a) return;
  $("wz-next").disabled = true;
  try {
    await rpc("save_prediction", { p_token: state.token, p_fixture_id: f.id, p_home: h, p_away: a });
    f.pred_home = h;
    f.pred_away = a;
  } catch (err) {
    toast(err.message, true);
    return paintWizard();
  }
  if (wz.i < wz.games.length - 1) {
    wz.i++;
    loadWizardGame();
    toast("Saved");
  } else {
    toast("All saved. Good luck!");
    closeWizard();
  }
}

$("keypad").addEventListener("click", (e) => {
  const k = e.target.closest("button")?.dataset.k;
  if (k) wizardKey(k);
});
document.querySelectorAll(".wz-side").forEach((b) => (b.onclick = () => { wz.side = b.dataset.side; paintWizard(); }));
$("wz-next").onclick = wizardNext;
$("wz-prev").onclick = () => {
  if (wz.side === "a") wz.side = "h";
  else if (wz.i > 0) { wz.i--; loadWizardGame(); return; }
  paintWizard();
};
$("wz-close").onclick = closeWizard;
document.addEventListener("keydown", (e) => {
  if ($("wizard").hidden) return;
  if (/^[0-9]$/.test(e.key)) wizardKey(e.key);
  else if (e.key === "Backspace") wizardKey("back");
  else if (e.key === "Enter") { e.preventDefault(); if (!$("wz-next").disabled) wizardNext(); }
  else if (e.key === "Tab") { e.preventDefault(); wz.side = wz.side === "h" ? "a" : "h"; paintWizard(); }
  else if (e.key === "Escape") closeWizard();
});
$("fixture-list").addEventListener("click", (e) => {
  if (e.target.id === "wizard-start") return openWizard();
  const card = e.target.closest(".fixture");
  if (card && e.target.closest(".badge") && !card.classList.contains("is-locked")) openWizard(Number(card.dataset.id));
});

$("round-select").addEventListener("change", (e) => {
  state.round = Number(e.target.value);
  renderFixtures();
});
function stepRound(d) {
  const rounds = roundsOf(state.fixtures);
  const i = rounds.indexOf(state.round) + d;
  if (i >= 0 && i < rounds.length) {
    state.round = rounds[i];
    $("round-select").value = state.round;
    renderFixtures();
  }
}
$("round-prev").onclick = () => stepRound(-1);
$("round-next").onclick = () => stepRound(1);

// ------------------------------------------------------------ table

async function loadTable() {
  try {
    const [rows, fixtures, log] = await Promise.all([
      rpc("get_table", { p_token: state.token }),
      state.fixtures.length ? state.fixtures : rpc("get_my_fixtures", { p_token: state.token }),
      rpc("get_change_log", { p_token: state.token }).catch(() => []),
    ]);
    $("change-log").innerHTML = log.length
      ? log
          .map((c) => `<li><span class="cl-when">${ukDayTime.format(new Date(c.at))}</span> <b>${esc(c.action)}</b>${c.round ? ` <span class="cl-round">${esc(roundName(c.round))}</span>` : ""} ${esc(c.details)} <span class="muted">by ${esc(c.admin)}</span></li>`)
          .join("")
      : `<li class="muted">Nothing yet.</li>`;
    state.fixtures = fixtures;
    const resulted = fixtures.filter((f) => f.home_score != null);
    const lastRound = resulted.length ? Math.max(...resulted.map((f) => f.round)) : 0;
    $("board-games").innerHTML = lastRound
      ? `<span>After round</span><b>${lastRound}</b>`
      : `<span>Season starts</span><b>R1</b>`;
    const mine = state.me ? state.me.team_name || state.me.name : null;
    const medal = ["gold", "silver", "bronze"];
    $("podium").innerHTML = rows.length && rows.some((r) => r.total > 0)
      ? rows
          .slice(0, 3)
          .map(
            (r, i) => `<div class="podium-card ${medal[r.position - 1] || ""} p${i + 1}">
              <div class="podium-pos">${r.position}</div>
              ${avatar(r.team_name)}
              <div class="podium-name">${esc(r.team_name)}</div>
              <div class="podium-pts"><b>${r.total}</b> pts</div>
            </div>`
          )
          .join("")
      : "";
    $("table-body").innerHTML = rows
      .map(
        (r) => `<tr class="${r.position === 1 && r.total > 0 ? "leader " : ""}${r.team_name === mine ? "me" : ""}">
          <td class="c-pos"><span class="pos ${r.total > 0 ? medal[r.position - 1] || "" : ""}">${r.position}</span></td>
          <td class="left"><div class="c-team">${avatar(r.team_name)}<span class="team-name">${esc(r.team_name)}</span>${r.team_name === mine ? '<span class="you">You</span>' : ""}</div></td>
          <td>${r.winners}</td><td>${r.margins}</td><td>${r.scores}</td><td>${r.reversed}</td>
          <td class="c-pts"><span class="total">${r.total}</span></td></tr>`
      )
      .join("");
  } catch (e) {
    toast(e.message, true);
  }
}

// ------------------------------------------------------------ admin

let adminRound = null;

async function loadAdmin() {
  try {
    const [fixtures, players] = await Promise.all([
      rpc("get_my_fixtures", { p_token: state.token }),
      rpc("admin_list_players", { p_token: state.token }),
    ]);
    state.fixtures = fixtures;
    if (adminRound == null) {
      const awaiting = fixtures.find((f) => f.locked && f.home_score == null);
      adminRound = awaiting ? awaiting.round : defaultRound(fixtures);
    }
    fillRoundSelect($("admin-round"), roundsOf(fixtures), adminRound);
    // Hide the reopen panel until the database has the round-lock update.
    $("reopen-form").closest(".card").hidden = !fixtures.length || !("round_lock_at" in fixtures[0]);
    const lockedRounds = roundsOf(fixtures).filter((r) => fixtures.some((f) => f.round === r && Date.now() >= new Date(f.round_lock_at)));
    fillRoundSelect($("reopen-round"), lockedRounds.length ? lockedRounds : roundsOf(fixtures), lockedRounds[lockedRounds.length - 1]);
    renderAdminFixtures();
    $("admin-players").innerHTML = players
      .map((p) => `<li>${esc(p.name)}${p.team_name ? ` <span class="muted">(${esc(p.team_name)})</span>` : ' <span class="muted">(no team name yet)</span>'}${p.is_admin ? " <b>admin</b>" : ""}${
        p.name === state.me.name ? "" : ` <button type="button" class="link danger" data-del="${p.id}" data-name="${esc(p.name)}">Delete</button>`}</li>`)
      .join("");
  } catch (e) {
    toast(e.message, true);
  }
}

function toLocalInput(iso) {
  // datetime-local value in UK time
  const d = new Date(iso);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(d)
      .map((p) => [p.type, p.value])
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

const teamOptions = (cur) =>
  ["TBC", ...Object.keys(CLUBS)].map((t) => `<option ${t === cur ? "selected" : ""}>${esc(t)}</option>`).join("");

function renderAdminFixtures() {
  $("admin-fixtures").innerHTML = state.fixtures
    .filter((f) => f.round === adminRound)
    .map(
      (f) => `<form class="admin-row" data-id="${f.id}">
        <span class="admin-teams">${badge(f.home_team, "sm")} ${esc(f.home_team)} <span class="muted">v</span> ${badge(f.away_team, "sm")} ${esc(f.away_team)}${f.venue && f.round >= 30 ? ` <span class="muted">(${esc(f.venue)})</span>` : ""}</span>
        ${f.round >= 30 ? `<span class="admin-setteams"><select name="th">${teamOptions(f.home_team)}</select> v <select name="ta">${teamOptions(f.away_team)}</select>
          <button type="submit" name="act" value="teams" class="secondary">Set teams</button></span>` : ""}
        <input type="number" min="0" name="h" value="${f.home_score ?? ""}" aria-label="Home score">
        <span>-</span>
        <input type="number" min="0" name="a" value="${f.away_score ?? ""}" aria-label="Away score">
        <button type="submit" name="act" value="result">Save result</button>
        <input type="datetime-local" name="ko" value="${toLocalInput(f.kickoff)}" title="Kick-off (UK time)">
        <button type="submit" name="act" value="kickoff" class="secondary">Set kick-off${f.time_confirmed ? "" : " (TBC)"}</button>
      </form>`
    )
    .join("");
}

$("admin-round").addEventListener("change", (e) => {
  adminRound = Number(e.target.value);
  renderAdminFixtures();
});

$("admin-fixtures").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  const act = e.submitter && e.submitter.value;
  const id = Number(form.dataset.id);
  try {
    if (act === "teams") {
      await rpc("admin_set_teams", { p_token: state.token, p_fixture_id: id, p_home: form.th.value, p_away: form.ta.value });
      toast("Teams set");
    } else if (act === "kickoff") {
      // Treat the entered time as UK time and let Postgres convert it.
      await rpc("admin_set_kickoff", { p_token: state.token, p_fixture_id: id, p_kickoff: `${form.ko.value.replace("T", " ")} Europe/London` });
      toast("Kick-off updated");
    } else {
      const h = form.h.value === "" ? null : parseInt(form.h.value, 10);
      const a = form.a.value === "" ? null : parseInt(form.a.value, 10);
      await rpc("admin_set_result", { p_token: state.token, p_fixture_id: id, p_home: h, p_away: a });
      toast(h == null ? "Result cleared" : "Result saved");
    }
    loadAdmin();
  } catch (err) {
    toast(err.message, true);
  }
});

$("reopen-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const round = Number($("reopen-round").value);
  const who = $("reopen-player").value.trim();
  const hours = Number($("reopen-hours").value);
  if (!confirm(`Reopen ${roundName(round)} for ${who || "everyone"} for ${hours} hour(s)? This goes in the change log.`)) return;
  try {
    await rpc("admin_reopen_round", { p_token: state.token, p_round: round, p_player_name: who, p_hours: hours, p_reason: $("reopen-reason").value });
    toast("Round reopened and logged");
    $("reopen-reason").value = "";
    loadAdmin();
  } catch (err) {
    toast(err.message, true);
  }
});

$("close-round").onclick = async () => {
  try {
    await rpc("admin_close_round", { p_token: state.token, p_round: Number($("reopen-round").value) });
    toast("Round closed");
  } catch (err) {
    toast(err.message, true);
  }
};

$("admin-players").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-del]");
  if (!b) return;
  const name = b.dataset.name;
  if (!confirm(`Delete ${name} for good? Their login, all their predictions and their place in the table will be removed. This cannot be undone and goes in the change log.`)) return;
  try {
    await rpc("admin_delete_player", { p_token: state.token, p_player_id: Number(b.dataset.del) });
    toast(`${name} deleted`);
    loadAdmin();
  } catch (err) {
    toast(err.message, true);
  }
});

$("player-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await rpc("admin_upsert_player", { p_token: state.token, p_name: $("player-name").value, p_pin: $("player-pin").value });
    toast("Player saved");
    e.target.reset();
    loadAdmin();
  } catch (err) {
    toast(err.message, true);
  }
});

// ------------------------------------------------------------ login and team name

// PIN pad on the login page. Logs in by itself once 4 digits are in.
function paintPin() {
  const n = $("login-pin").value.length;
  [...$("pin-dots").children].forEach((d, i) => d.classList.toggle("on", i < n));
  $("login-go").disabled = n !== 4;
}
function pinKey(k) {
  const pin = $("login-pin");
  if (k === "clear") pin.value = "";
  else if (k === "back") pin.value = pin.value.slice(0, -1);
  else if (pin.value.length < 4) pin.value += k;
  paintPin();
  if (pin.value.length === 4 && $("login-name").value.trim()) $("login-form").requestSubmit();
}
$("login-keypad").addEventListener("click", (e) => {
  const k = e.target.closest("button")?.dataset.k;
  if (k) pinKey(k);
});
document.addEventListener("keydown", (e) => {
  if ($("view-login").hidden || !$("wizard").hidden || e.target === $("login-name")) return;
  if (/^[0-9]$/.test(e.key)) pinKey(e.key);
  else if (e.key === "Backspace") pinKey("back");
});

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if ($("login-pin").value.length !== 4) return toast("Enter your 4-digit PIN", true);
  try {
    const res = await rpc("login", { p_name: $("login-name").value, p_pin: $("login-pin").value });
    if (res.error) {
      $("login-pin").value = "";
      paintPin();
      $("pin-dots").classList.remove("shake");
      void $("pin-dots").offsetWidth;
      $("pin-dots").classList.add("shake");
      return toast(res.error, true);
    }
    state.token = res.token;
    localStorage.setItem("slp_token", res.token);
    $("login-pin").value = "";
    paintPin();
    start();
  } catch (err) {
    $("login-pin").value = "";
    paintPin();
    toast(err.message, true);
  }
});

$("setup-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const res = await rpc("claim_admin", { p_name: $("setup-name").value, p_pin: $("setup-pin").value });
    if (res.error) return toast(res.error, true);
    state.token = res.token;
    localStorage.setItem("slp_token", res.token);
    toast("Admin login created");
    start();
  } catch (err) {
    toast(err.message, true);
  }
});

$("team-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("team-name").value.trim();
  if (!confirm(`Set your team name to "${name}"? You cannot change it later.`)) return;
  try {
    await rpc("set_team_name", { p_token: state.token, p_team_name: name });
    toast("Team name saved");
    start();
  } catch (err) {
    toast(err.message, true);
  }
});

$("team-later").onclick = () => {
  sessionStorage.setItem("slp_team_later", "1");
  show("predictions");
};

document.querySelectorAll("#nav [data-view]").forEach((b) => (b.onclick = () => show(b.dataset.view)));
$("logout").onclick = () => logout(false);

start();
