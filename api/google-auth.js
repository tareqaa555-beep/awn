// ============================================================
// عون — بدء ربط Google OAuth (Gmail + Calendar)
// GET /api/google-auth            → يرجع { url } لموافقة المستخدم
// GET /api/google-auth?action=status → يرجع { connected, expires_at }
// يتطلب: Authorization: Bearer <توكن Supabase للمستخدم>
// النطاقات: قراءة بريد + إنشاء مسودات + إرسال بموافقة + تقويم
// الرد إلى: https://awn-ten.vercel.app/api/google-callback
// ============================================================
const g = require("./_google");

const REDIRECT_URI = "https://awn-ten.vercel.app/api/google-callback";
const SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/calendar.events"
];

module.exports = async (req, res) => {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (req.method !== "GET") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  const v = await g.verifyUser(req);
  if (v.error) {
    res.status(v.status).json({ error: v.error });
    return;
  }

  const q = new URL(req.url, "http://x").searchParams;
  if (q.get("action") === "status") {
    const row = await g.loadTokens(v.user.id);
    const connected = !!(row && row.refresh_token);
    res.status(200).json({ connected, expires_at: row ? row.expires_at : null });
    return;
  }

  const clientId = process.env.GOOGLE_CLIENT_ID || "";
  if (!clientId) {
    res.status(503).json({ error: "google_not_configured" });
    return;
  }
  // state = توكن Supabase للمستخدم: دالة الرد تتحقق منه ثم تربط التوكنات به.
  const url = "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    state: v.token
  }).toString();
  res.status(200).json({ url });
};
