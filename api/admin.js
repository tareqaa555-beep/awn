// ============================================================
// عون — لوحة الإدارة: إحصائيات حقيقية من Supabase (Vercel)
// قراءة فقط — لا إجراءات كتابة إطلاقًا.
// علامة حيوية للتحقق: awnAdminLive-20261210
// ------------------------------------------------------------
// التحقق من الإدارة خادمي فقط: يقرأ role من جدول profiles
// عبر service_role — الواجهة لا تستطيع منح نفسها الصلاحية.
// متغيرات بيئة Vercel (لا تُلمس):
//   SUPABASE_URL / SUPABASE_ANON_KEY  (اختياري — من supabase-config)
//   SUPABASE_SERVICE_ROLE_KEY         (إجباري — مفتاح legacy service_role)
// يحتاج: profiles.role عمود (admin-setup.sql) + grant service_role.
// ============================================================

function supaConfig() {
  let url = process.env.SUPABASE_URL || "";
  let anonKey = process.env.SUPABASE_ANON_KEY || "";
  if (!url || !anonKey) {
    try {
      const cfg = require("../supabase-config.js");
      if (cfg && cfg.url) url = url || cfg.url;
      if (cfg && cfg.anonKey) anonKey = anonKey || cfg.anonKey;
    } catch (e) { /* env فقط */ }
  }
  return { url: String(url).replace(/\/$/, ""), anonKey: String(anonKey).trim() };
}

function serviceKey() {
  return String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
}

// طلب REST العام — key هو anon أو service_role
async function rest(cfg, key, path, headers) {
  const res = await fetch(cfg.url + path, {
    headers: Object.assign({
      apikey: key,
      Authorization: "Bearer " + key,
      Accept: "application/json"
    }, headers || {})
  });
  return res;
}

// عدّ الصفوف من ترويسة content-range دون جلبها (count=exact + limit=0)
async function countRows(cfg, svc, table, query) {
  try {
    const r = await rest(cfg, svc, "/rest/v1/" + table + "?" + (query || "") + "&select=id&limit=0", { Prefer: "count=exact" });
    if (!r.ok) return null;
    const cr = r.headers && r.headers.get("content-range");
    if (!cr) return null;
    const n = parseInt(String(cr).split("/")[1], 10);
    return isNaN(n) ? null : n;
  } catch (e) {
    return null;
  }
}

module.exports = async (req, res) => {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (req.method !== "POST") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }

  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token) {
    res.status(401).json({ error: "not_logged_in" });
    return;
  }

  const cfg = supaConfig();
  if (!cfg.url || !cfg.anonKey) {
    res.status(503).json({ error: "supabase_not_configured" });
    return;
  }

  // 1) التحقق من المستخدم عبر توكنه
  let user;
  try {
    const uRes = await rest(cfg, cfg.anonKey, "/auth/v1/user", { Authorization: "Bearer " + token });
    if (!uRes.ok) {
      res.status(401).json({ error: "invalid_token" });
      return;
    }
    user = await uRes.json();
  } catch (e) {
    res.status(502).json({ error: "auth_check_failed" });
    return;
  }
  if (!user || !user.id) {
    res.status(401).json({ error: "invalid_token" });
    return;
  }

  const svc = serviceKey();
  if (!svc) {
    // اللوحة غير مهيأة خادميًا بعد — لا تُعرض أي أرقام هنا
    res.status(503).json({ error: "admin_not_configured" });
    return;
  }

  // 2) هل هذا المستخدم مسؤول؟ (يُقرأ خادميًا من profiles.role)
  let isAdmin = false;
  try {
    const pRes = await rest(cfg, svc, "/rest/v1/profiles?select=role&id=eq." + encodeURIComponent(user.id) + "&limit=1");
    if (pRes.ok) {
      const rows = await pRes.json();
      if (Array.isArray(rows) && rows[0] && rows[0].role === "admin") isAdmin = true;
    }
  } catch (e) { /* يُرفض عبر not_admin */ }
  if (!isAdmin) {
    res.status(403).json({ error: "not_admin" });
    return;
  }

  // 3) إجراءات الاشتراكات (للمسؤول فقط — بعد فحص role أعلاه)
  // action: requests | approve | reject | set_plan — بدون action تبقى الإحصائيات كما هي
  const reqBody = (req.body && typeof req.body === "object") ? req.body : {};
  const action = String(reqBody.action || "");
  if (action === "requests") {
    try {
      const r = await rest(cfg, svc, "/rest/v1/subscription_requests?select=id,user_id,user_email,plan,status,note,created_at&status=eq.pending&order=created_at.desc&limit=50");
      const rows = r.ok ? await r.json() : [];
      res.status(200).json({ ok: true, requests: Array.isArray(rows) ? rows : [] });
    } catch (e) { res.status(502).json({ error: "requests_failed" }); }
    return;
  }
  if (action === "approve" || action === "reject" || action === "set_plan") {
    const plan = String(reqBody.plan || "pro").toLowerCase();
    const days = Math.max(1, Math.min(3650, parseInt(reqBody.days || "30", 10) || 30));
    let targetUser = reqBody.user_id ? String(reqBody.user_id) : "";
    const requestId = reqBody.request_id ? String(reqBody.request_id) : "";
    try {
      if (action !== "set_plan" && requestId) {
        const rr = await rest(cfg, svc, "/rest/v1/subscription_requests?select=id,user_id,user_email,plan&status=eq.pending&id=eq." + encodeURIComponent(requestId) + "&limit=1");
        const rrows = rr.ok ? await rr.json() : [];
        if (Array.isArray(rrows) && rrows[0]) {
          if (!targetUser) targetUser = rrows[0].user_id || "";
          if (!reqBody.plan) reqBody._planFromReq = true;
        }
      }
      if (!targetUser) { res.status(400).json({ error: "missing_user" }); return; }
      if (action === "reject") {
        if (requestId) await rest(cfg, svc, "/rest/v1/subscription_requests?id=eq." + encodeURIComponent(requestId), { method: "PATCH", body: JSON.stringify({ status: "rejected", reviewed_at: new Date().toISOString() }) });
        res.status(200).json({ ok: true, rejected: true });
        return;
      }
      const finalPlan = ["free", "pro", "team"].includes(plan) ? plan : "pro";
      // تفعيل الخطة: تحديث الملف + سجل اشتراك
      const exp = finalPlan === "free" ? null : new Date(Date.now() + days * 864e5).toISOString();
      await rest(cfg, svc, "/rest/v1/profiles?id=eq." + encodeURIComponent(targetUser), { method: "PATCH", body: JSON.stringify({ plan: finalPlan, plan_expires_at: exp }) });
      await rest(cfg, svc, "/rest/v1/subscriptions?user_id=eq." + encodeURIComponent(targetUser) + "&status=eq.active", { method: "PATCH", body: JSON.stringify({ status: "expired" }) });
      await rest(cfg, svc, "/rest/v1/subscriptions", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ user_id: targetUser, plan: finalPlan, status: "active", started_at: new Date().toISOString(), expires_at: exp }) });
      if (requestId) await rest(cfg, svc, "/rest/v1/subscription_requests?id=eq." + encodeURIComponent(requestId), { method: "PATCH", body: JSON.stringify({ status: "approved", reviewed_at: new Date().toISOString() }) });
      res.status(200).json({ ok: true, plan: finalPlan, expires_at: exp });
    } catch (e) { res.status(502).json({ error: "action_failed" }); }
    return;
  }

  // 4) إحصائيات حقيقية — قراءة فقط
  const stats = {
    users: null, plans: { free: null, pro: null, team: null, other: null },
    new7: null, new30: null, tasks: null, reminders: null,
    aiMessagesToday: null, aiActiveToday: null,
    telegramLinks: null, googleLinks: null
  };

  try {
    const pRes = await rest(cfg, svc, "/rest/v1/profiles?select=id,plan,created_at&order=created_at.desc");
    if (pRes.ok) {
      const rows = await pRes.json();
      if (Array.isArray(rows)) {
        stats.users = rows.length;
        const plans = { free: 0, pro: 0, team: 0, other: 0 };
        const now = Date.now();
        let n7 = 0, n30 = 0;
        rows.forEach(r => {
          const p = String(r.plan || "free").toLowerCase();
          if (p === "free" || p === "pro" || p === "team") plans[p]++; else plans.other++;
          const t = r.created_at ? new Date(r.created_at).getTime() : 0;
          if (t && now - t <= 7 * 864e5) n7++;
          if (t && now - t <= 30 * 864e5) n30++;
        });
        stats.plans = plans;
        stats.new7 = n7;
        stats.new30 = n30;
      }
    }
  } catch (e) { /* تبقى null — تُعرض كـ «—» في الواجهة */ }

  stats.tasks = await countRows(cfg, svc, "tasks");
  stats.reminders = await countRows(cfg, svc, "reminders");

  try {
    const today = new Date().toISOString().slice(0, 10);
    const uRes = await rest(cfg, svc, "/rest/v1/ai_usage?select=messages&usage_date=eq." + today);
    if (uRes.ok) {
      const rows = await uRes.json();
      if (Array.isArray(rows)) {
        stats.aiMessagesToday = rows.reduce((a, r) => a + (Number(r.messages) || 0), 0);
        stats.aiActiveToday = rows.length;
      }
    }
  } catch (e) { /* null */ }

  stats.telegramLinks = await countRows(cfg, svc, "telegram_links");
  stats.googleLinks = await countRows(cfg, svc, "google_tokens");

  res.status(200).json({
    ok: true,
    stats,
    created_at: new Date().toISOString()
  });
};
