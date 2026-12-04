// UCAN with UCLAN Super League Predictions Table 2027
// Plain JavaScript, no build step. Talks to Supabase only through the
// locked-down functions in supabase/schema.sql.

const CFG = window.APP_CONFIG || {};
const $ = (id) => document.getElementById(id);
const state = { token: localStorage.getItem("slp_token"), me: null, fixtures: [], round: null };

// Club colours for the fallback badges. To use a real club logo, drop a PNG
// into assets/logos/<slug>.png (for example assets/logos/wigan-warriors.png)
// and add the slug to LOGO_FILES below.
const LOGO_FILES = new Set([
  // "wigan-warriors",
]);
const CLUBS = {
  "Bradford Bulls": ["BRA", "#c8102e", "#ffb81c"],
  "Castleford Tigers": ["CAS", "#f7a800", "#000000"],
  "Catalans Dragons": ["CAT", "#e2001a", "#ffd200"],
  "Huddersfield Giants": ["HUD", "#7a1f3d", "#f2a900"],
  "Hull FC": ["HFC", "#000000", "#ffffff"],
  "Hull KR": ["HKR", "#e30613", "#ffffff"],
  "Leeds Rhinos": ["LEE", "#1d3a8a", "#f7c200"],
  "Leigh Leopards": ["LEI", "#e4002b", "#ffffff"],
  "London Broncos": ["LON", "#002f6c", "#e4002b"],
  "St Helens": ["STH", "#ffffff", "#e30613"],
  "Toulouse Olympique XIII": ["TOU", "#6a2c91", "#ffffff"],
  "Wakefield Trinity": ["WAK", "#0055a4", "#e30613"],
  "Warrington Wolves": ["WAR", "#003a8c", "#ffcc00"],
  "Wigan Warriors": ["WIG", "#c8102e", "#ffffff"],
  "York RLFC": ["YOR", "#000000", "#d4af37"],
};

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function badge(team) {
  const [abbr, bg, fg] = CLUBS[team] || [team.slice(0, 3).toUpperCase(), "#555", "#fff"];
  const img = LOGO_FILES.has(slug(team)) ? `<img src="assets/logos/${slug(team)}.png" alt="">` : "";
  return `<span class="badge" style="background:${bg};color:${fg}">${img}${abbr}</span>`;
}

const ukDate = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", weekday: "short", day: "numeric", month: "short" });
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
  sel.innerHTML = rounds.map((r) => `<option value="${r}" ${r === current ? "selected" : ""}>Round ${r}</option>`).join("");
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
  $("fixture-list").innerHTML =
    (played ? `<p class="round-total">Your points this round: <b>${total}</b></p>` : "") +
    list
      .map((f) => {
        const ko = new Date(f.kickoff);
        const when = `${ukDate.format(ko)} ${f.time_confirmed ? ukTime.format(ko) : "time TBC"}`;
        const hasPred = f.pred_home != null;
        let right;
        if (!f.locked) {
          right = `<form class="pred" data-id="${f.id}">
              <input type="number" min="0" max="150" name="h" value="${hasPred ? f.pred_home : ""}" aria-label="${esc(f.home_team)} score" required>
              <span>-</span>
              <input type="number" min="0" max="150" name="a" value="${hasPred ? f.pred_away : ""}" aria-label="${esc(f.away_team)} score" required>
              <button type="submit">${hasPred ? "Update" : "Save"}</button>
            </form>`;
        } else {
          const result = f.home_score != null ? `<span class="result">FT ${f.home_score}-${f.away_score}</span>` : `<span class="muted">Awaiting result</span>`;
          const mine = hasPred ? `You: ${f.pred_home}-${f.pred_away}` : `<span class="muted">No prediction</span>`;
          const pts = f.points != null ? `<span class="pts pts-${f.points}">${f.points} pts</span>` : "";
          right = `<div class="locked">${result}<span>${mine}</span>${pts}</div>`;
        }
        return `<div class="fixture card">
            <div class="when">${when}${f.locked ? ' <span class="lock">Locked</span>' : ""}<span class="venue">${esc(f.venue || "")}</span></div>
            <div class="teams">
              <div class="team">${badge(f.home_team)}<span>${esc(f.home_team)}</span></div>
              <div class="team">${badge(f.away_team)}<span>${esc(f.away_team)}</span></div>
            </div>
            ${right}
          </div>`;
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
    const rows = await rpc("get_table", { p_token: state.token });
    $("table-body").innerHTML = rows
      .map(
        (r) => `<tr>
          <td>${r.position}</td><td class="left">${esc(r.team_name)}</td>
          <td>${r.winners}</td><td>${r.margins}</td><td>${r.scores}</td><td>${r.reversed}</td>
          <td class="total">${r.total}</td></tr>`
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
    renderAdminFixtures();
    $("admin-players").innerHTML = players
      .map((p) => `<li>${esc(p.name)}${p.team_name ? ` <span class="muted">(${esc(p.team_name)})</span>` : ' <span class="muted">(no team name yet)</span>'}${p.is_admin ? " <b>admin</b>" : ""}</li>`)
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

function renderAdminFixtures() {
  $("admin-fixtures").innerHTML = state.fixtures
    .filter((f) => f.round === adminRound)
    .map(
      (f) => `<form class="admin-row" data-id="${f.id}">
        <span class="admin-teams">${esc(f.home_team)} v ${esc(f.away_team)}</span>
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
    if (act === "kickoff") {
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

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const res = await rpc("login", { p_name: $("login-name").value, p_pin: $("login-pin").value });
    if (res.error) return toast(res.error, true);
    state.token = res.token;
    localStorage.setItem("slp_token", res.token);
    $("login-pin").value = "";
    start();
  } catch (err) {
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
