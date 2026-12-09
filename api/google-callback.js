// ============================================================
// عون — إتمام ربط Google OAuth (إعادة التوجيه من Google)
// GET /api/google-callback?code=...&state=<توكن Supabase>
// يبدّل الكود بتوكنات ويحفظها في public.google_tokens (service_role)
// ثم يعيد المستخدم للتطبيق: /?connected=google أو /?error=...
// ============================================================
const g = require("./_google");
const APP_HOME = "https://awn-ten.vercel.app/";

function redirect(res, qs) {
  res.writeHead(302, { Location: APP_HOME + qs });
  res.end();
}

module.exports = async (req, res) => {
  if (req.method !== "GET") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  const q = new URL(req.url, "http://x").searchParams;
  const code = q.get("code");
  const state = q.get("state");
  if (q.has("error") || !code || !state) {
    redirect(res, "?error=google_link_failed");
    return;
  }

  // التحقق من state = توكن Supabase للمستخدم
  const cfg = g.supaConfig();
  let user;
  try {
    const r = await g.supaFetch(cfg.url + "/auth/v1/user", cfg.anonKey, state);
    if (!r.ok) { redirect(res, "?error=google_link_failed"); return; }
    user = await r.json();
  } catch (e) { redirect(res, "?error=google_link_failed"); return; }
  if (!user || !user.id) { redirect(res, "?error=google_link_failed"); return; }

  const clientId = process.env.GOOGLE_CLIENT_ID || "";
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET || "";
  if (!clientId || !clientSecret) { redirect(res, "?error=google_not_configured"); return; }

  let data;
  try {
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: "https://awn-ten.vercel.app/api/google-callback",
        grant_type: "authorization_code"
      }).toString()
    });
    if (!r.ok) { redirect(res, "?error=google_link_failed"); return; }
    data = await r.json();
  } catch (e) { redirect(res, "?error=google_link_failed"); return; }

  if (!data || !data.access_token) { redirect(res, "?error=google_link_failed"); return; }
  const expiresAt = data.expires_in
    ? new Date(Date.now() + data.expires_in * 1000).toISOString()
    : null;

  const ok = await g.saveTokens({
    user_id: user.id,
    access_token: data.access_token,
    refresh_token: data.refresh_token || null,
    scope: data.scope || null,
    expires_at: expiresAt
  });
  if (!ok) { redirect(res, "?error=google_save_failed"); return; }
  redirect(res, "?connected=google");
};
