// Awn team + DMs API (Vercel serverless). Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
function cfgGet() {
  let url = String(process.env.SUPABASE_URL || "").trim();
  let anon = String(process.env.SUPABASE_ANON_KEY || "").trim();
  if (!url || !anon) {
    try {
      const c = require("../supabase-config.js");
      if (c && c.url) url = url || String(c.url).trim();
      if (c && c.anonKey) anon = anon || String(c.anonKey).trim();
    } catch (e) {}
  }
  return { url: url.replace(/\/$/, ""), anon, svc: String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim() };
}
async function db(cfg, path, method, body) {
  const headers = { apikey: cfg.svc, "Content-Type": "application/json", Prefer: "return=representation" };
  if (/^eyJ/.test(cfg.svc)) headers.Authorization = "Bearer " + cfg.svc;
  const res = await fetch(cfg.url + "/rest/v1/" + path, {
    method: method || "GET",
    headers: headers,
    body: body ? JSON.stringify(body) : undefined
  });
  let data = null;
  try { data = await res.json(); } catch (e) {}
  if (!res.ok) { try { console.error("[team] db http", res.status, path.split("?")[0], "url_host=" + urlHost(cfg), "key_kind=" + keyKind(cfg.svc), "key_len=" + cfg.svc.length, JSON.stringify(data).slice(0,400)); } catch (e2) {} }
  return { ok: res.ok, status: res.status, data };
}
function arr(d){ return Array.isArray(d) ? d : []; }
// awnSearchFix-20261209: diagnostics — include status/code/message so auth-key errors are recognizable, not "unknown"
function dbDiag(s){
  const d = (s && s.data) || {};
  const code = d.code ? String(d.code) : "nocode";
  const msg = d.message ? String(d.message).replace(/\s+/g," ").slice(0,120) : "no_message";
  let mapped = code;
  if (s && s.status === 401 && /invalid authentication credentials/i.test(msg)) mapped = "bad_service_key";
  if (s && s.status === 401 && /no api key/i.test(msg)) mapped = "no_api_key";
  return ((s && s.status) || "?") + ":" + mapped + ":" + msg;
}
function urlHost(cfg){ try { return new URL(cfg.url).hostname.split(".")[0]; } catch (e) { return "parse_fail"; } }
function keyKind(svc) { const k = String(svc || ""); if (!k) return "missing"; if (/^eyJ/.test(k)) return "legacy_eyJ"; if (/^sb_secret_/.test(k)) return "sb_secret"; return "other"; }
// الدور داخل JWT — للتشخيص فقط: service_role = المفتاح الخدمي الصحيح، و anon = أن اللصق كان مفتاحًا عامًا (b64 payload فقط، لا أسرار)
function keyRole(svc) {
  const k = String(svc || "");
  if (!k) return "missing";
  if (/^sb_secret_/.test(k)) return "sb_secret";
  if (!/^eyJ/.test(k)) return "other";
  try {
    const parts = k.split(".");
    if (parts.length < 2) return "jwt_bad";
    let b = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    while (b.length % 4) b += "=";
    const p = JSON.parse(Buffer.from(b, "base64").toString("utf8"));
    const role = p && p.role ? String(p.role).replace(/[^a-z_]/gi, "").slice(0, 24) : "";
    return role || "jwt_norole";
  } catch (e) { return "jwt_parse_fail"; }
}
// awnKeyFix-20261210: safe diagnostics — url_host/key_kind/key_len only, never secret values
function dbMsg(s, cfg) { return dbDiag(s) + " url_host=" + urlHost(cfg || {}) + " key_kind=" + keyKind(cfg && cfg.svc) + " key_role=" + keyRole(cfg && cfg.svc) + " key_len=" + String((cfg && cfg.svc) || "").length; }
function isUuid(v){ return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || "")); }
module.exports = async (req, res) => {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (req.method !== "POST") { res.status(405).json({ error: "method_not_allowed" }); return; }
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  const action = body && body.action;
  const cfg = cfgGet();
  if (!cfg.url || !cfg.anon || !cfg.svc) { res.status(503).json({ error: "team_not_configured" }); return; }
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token) { res.status(401).json({ error: "not_logged_in" }); return; }
  let me = null;
  try {
    const vr = await fetch(cfg.url + "/auth/v1/user", { headers: { apikey: cfg.anon, Authorization: "Bearer " + token } });
    if (vr.ok) me = await vr.json();
  } catch (e) {}
  if (!me || !me.id) { res.status(401).json({ error: "invalid_token" }); return; }
  const myId = me.id;
  const done = (o) => res.status(200).json(o);
  const isMember = async (teamId) => {
    if (!isUuid(teamId)) return false;
    const chk = await db(cfg, "team_members?select=role&team_id=eq." + teamId + "&user_id=eq." + myId, "GET", null);
    return chk.ok && Array.isArray(chk.data) && chk.data.length > 0;
  };
  try {
    if (action === "search") {
      const q = String(body.q || "").trim();
      if (q.length < 2) return done({ users: [] });
      const path = "profiles?select=id,email,display_name&or=(email.ilike.*" + encodeURIComponent(q) + "*,display_name.ilike.*" + encodeURIComponent(q) + "*)&limit=10";
      const s1 = await db(cfg, path, "GET", null);
      if (!s1.ok) return res.status(503).json({ error: "db_error: " + dbMsg(s1, cfg) });
      return done({ users: arr(s1.data).filter(u => u.id !== myId) });
    }
    if (action === "send") {
      const toId = String(body.toId || "");
      const text = String(body.body || "").trim().slice(0, 2000);
      if (!isUuid(toId) || !text) return res.status(400).json({ error: "bad_input" });
      const s2 = await db(cfg, "dms", "POST", { from_id: myId, to_id: toId, body: text });
      return s2.ok ? done({ ok: true }) : res.status(400).json({ error: "send_failed: " + dbMsg(s2, cfg) });
    }
    if (action === "inbox") {
      const s3 = await db(cfg, "dms?select=id,body,created_at,from_id,to_id&or=(from_id.eq." + myId + ",to_id.eq." + myId + ")&order=created_at.desc&limit=50", "GET", null);
      if (!s3.ok) return res.status(503).json({ error: "db_error: " + dbMsg(s3, cfg) });
      const rows = arr(s3.data);
      const ids = Array.from(new Set(rows.flatMap(x => [x.from_id, x.to_id]).filter(id => id && id !== myId)));
      const names = {};
      if (ids.length) {
        const s4 = await db(cfg, "profiles?select=id,email,display_name&id=in.(" + ids.join(",") + ")", "GET", null);
        arr(s4.data).forEach(u => { names[u.id] = u.display_name || u.email; });
      }
      return done({ messages: rows.map(m => ({ id: m.id, body: m.body, at: m.created_at, mine: m.from_id === myId, other: names[m.from_id === myId ? m.to_id : m.from_id] || "مستخدم" })) });
    }
    if (action === "createTeam") {
      const name = String(body.name || "").trim().slice(0, 80);
      if (!name) return res.status(400).json({ error: "bad_name" });
      const t1 = await db(cfg, "teams", "POST", { name: name, owner_id: myId });
      if (!t1.ok) return res.status(400).json({ error: "create_failed: " + dbMsg(t1, cfg) });
      const team = arr(t1.data)[0];
      if (!team) return res.status(503).json({ error: "db_error: empty_create" });
      await db(cfg, "team_members", "POST", { team_id: team.id, user_id: myId, role: "owner" });
      return done({ team: team });
    }
    if (action === "myTeams") {
      const m1 = await db(cfg, "team_members?select=role,team_id&user_id=eq." + myId, "GET", null);
      if (!m1.ok) return res.status(503).json({ error: "db_error: " + dbMsg(m1, cfg) });
      const ids = arr(m1.data).map(x => x.team_id);
      if (!ids.length) return done({ teams: [] });
      const t2 = await db(cfg, "teams?select=*&id=in.(" + ids.join(",") + ")", "GET", null);
      if (!t2.ok) return res.status(503).json({ error: "db_error: " + dbMsg(t2, cfg) });
      const teams = arr(t2.data).map(tm => Object.assign({}, tm, { role: (arr(m1.data).find(x => x.team_id === tm.id) || {}).role || "member" }));
      return done({ teams: teams });
    }
    if (action === "addMember") {
      const teamId = String(body.teamId || "");
      const email = String(body.email || "").trim().toLowerCase();
      if (!isUuid(teamId) || email.indexOf("@") < 0) return res.status(400).json({ error: "bad_input" });
      const chk = await db(cfg, "team_members?select=role&team_id=eq." + teamId + "&user_id=eq." + myId, "GET", null);
      if (!chk.data || !chk.data.length) return res.status(403).json({ error: "not_member" });
      const uu = await db(cfg, "profiles?select=id&email=eq." + encodeURIComponent(email), "GET", null);
      if (!uu.data || !uu.data.length) return res.status(404).json({ error: "user_not_found", hint: "المستخدم لا حساب له في عون بعد" });
      const a1 = await db(cfg, "team_members", "POST", { team_id: teamId, user_id: uu.data[0].id, role: "member" });
      return a1.ok ? done({ ok: true }) : res.status(400).json({ error: "add_failed: " + dbMsg(a1, cfg) });
    }
    if (action === "teamTasks") {
      const teamId = String(body.teamId || "");
      if (!isUuid(teamId)) return res.status(400).json({ error: "bad_input" });
      if (!(await isMember(teamId))) return res.status(403).json({ error: "not_member" });
      const k1 = await db(cfg, "team_tasks?select=*&team_id=eq." + teamId + "&order=created_at.desc", "GET", null);
      if (!k1.ok) return res.status(503).json({ error: "db_error: " + dbMsg(k1, cfg) });
      return done({ tasks: arr(k1.data) });
    }
    if (action === "addTask") {
      const teamId = String(body.teamId || "");
      const title = String(body.title || "").trim().slice(0, 300);
      if (!isUuid(teamId) || !title) return res.status(400).json({ error: "bad_input" });
      if (!(await isMember(teamId))) return res.status(403).json({ error: "not_member" });
      const k2 = await db(cfg, "team_tasks", "POST", { team_id: teamId, title: title, created_by: myId });
      return k2.ok ? done({ task: arr(k2.data)[0] }) : res.status(400).json({ error: "add_failed: " + dbMsg(k2, cfg) });
    }
    if (action === "toggleTask") {
      const id = String(body.id || "");
      if (!isUuid(id)) return res.status(400).json({ error: "bad_input" });
      const one = await db(cfg, "team_tasks?select=id,team_id&id=eq." + id, "GET", null);
      const taskRow = one.ok && Array.isArray(one.data) ? one.data[0] : null;
      if (!taskRow) return res.status(404).json({ error: "task_not_found" });
      if (!(await isMember(taskRow.team_id))) return res.status(403).json({ error: "not_member" });
      const k3 = await db(cfg, "team_tasks?id=eq." + id + "&team_id=eq." + taskRow.team_id, "PATCH", { done: !!body.done });
      return k3.ok ? done({ ok: true }) : res.status(400).json({ error: "toggle_failed" });
    }
    return res.status(400).json({ error: "unknown_action" });
  } catch (e) {
    console.error("[team] exception", e && e.message);
    return res.status(500).json({ error: "server_error: " + String((e && e.message) || "exception").slice(0,120) });
  }
};
