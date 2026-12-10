// ============================================================
// عون — صفحة معاينة HTML مولّدة (marker: awnPreview-20261210) (Vercel Serverless)
// يقرأ صفحة محفوظة في public.preview_pages عبر service_role ويعرضها مباشرة:
//   https://awn-ten.vercel.app/preview/<id>            (عبر rewrite في vercel.json)
//   https://awn-ten.vercel.app/api/preview?id=<id>      (مباشرة)
//   ...?dl=1                                           (تنزيل كملف HTML)
// متغيرات Vercel: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (سرية — للخادم فقط)
// المعرّفات عشوائية (uuid) فلا يمكن التخمين — لا يحتاج تسجيل دخول.
// ============================================================

async function supaGet(url, svc) {
  const headers = { apikey: svc, "Content-Type": "application/json" };
  if (/^eyJ/.test(svc)) headers.Authorization = "Bearer " + svc;
  let res;
  try {
    res = await fetch(url, { method: "GET", headers: headers });
  } catch (e) {
    return { ok: false, status: 0, data: null };
  }
  let data = null;
  try { data = await res.json(); } catch (e) {}
  return { ok: res.ok, status: res.status, data: data };
}
function arr(d) { return Array.isArray(d) ? d : []; }

module.exports = async (req, res) => {
  const q = (req && req.query) || {};
  const id = String(q.id || "").trim();
  if (!id) { res.status(400).json({ error: "missing_id" }); return; }
  if (!/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(id)) {
    res.status(400).json({ error: "bad_id" }); return;
  }
  const sbUrl = String(process.env.SUPABASE_URL || "").replace(/\/$/, "");
  const svc = String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!sbUrl || !svc) { res.status(503).json({ error: "not_configured" }); return; }

  const r = await supaGet(sbUrl + "/rest/v1/preview_pages?select=id,html&" +
    "id=eq." + encodeURIComponent(id) + "&limit=1", svc);
  if (!r.ok) {
    const code = r.data && r.data.code ? String(r.data.code) : "";
    if (r.status === 404 && (code === "42P01" || code === "PGRST205")) {
      res.status(503).json({ error: "preview_not_configured" }); return;
    }
    if (r.status === 401) { res.status(503).json({ error: "preview_not_configured" }); return; }
    try { console.error("[preview] db http", r.status, code || "nocode"); } catch (e) {}
    res.status(502).json({ error: "preview_db_error" }); return;
  }
  const rows = arr(r.data);
  if (!rows.length || !rows[0].html) { res.status(404).json({ error: "not_found" }); return; }
  const html = String(rows[0].html);
  const dl = q.dl === "1" || q.dl === "true";
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: https:; media-src data: https:; font-src data: https:; connect-src https:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"
  );
  res.setHeader("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (dl) res.setHeader("Content-Disposition", "attachment; filename=\"awn-preview.html\"");
  res.status(200).send(html);
};
