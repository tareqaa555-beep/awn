// ============================================================
// عون — تقويم Google عبر Calendar API (للمستخدم المربوط فقط)
// POST /api/google-cal  { action: "list"|"create", ... }
// يتطلب: Authorization: Bearer <توكن Supabase للمستخدم>
// ============================================================
const g = require("./_google");

async function calFetch(path, token, options) {
  const res = await fetch("https://www.googleapis.com/calendar/v3/calendars/primary/" + path, Object.assign({}, options || {}, {
    headers: Object.assign({ Authorization: "Bearer " + token }, (options && options.headers) || {})
  }));
  return res;
}

module.exports = async (req, res) => {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (req.method !== "POST") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  const v = await g.verifyUser(req);
  if (v.error) {
    res.status(v.status).json({ error: v.error });
    return;
  }

  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch (e) { body = {}; }
  }
  const action = body && body.action;

  const token = await g.validAccessToken(v.user.id);
  if (!token) {
    res.status(400).json({ error: "google_not_connected" });
    return;
  }

  try {
    if (action === "list") {
      const timeMin = encodeURIComponent(new Date().toISOString());
      const r = await calFetch(
        "events?timeMin=" + timeMin + "&orderBy=startTime&singleEvents=true&maxResults=20",
        token
      );
      if (!r.ok) { res.status(502).json({ error: "calendar_list_failed", status: r.status }); return; }
      const d = await r.json();
      const events = (d.items || []).map(e => ({
        id: e.id,
        title: e.summary || "(بدون عنوان)",
        start: (e.start && (e.start.dateTime || e.start.date)) || "",
        end: (e.end && (e.end.dateTime || e.end.date)) || "",
        description: e.description || "",
        location: e.location || ""
      }));
      res.status(200).json({ events });
      return;
    }

    if (action === "create") {
      const title = String(body.title || "").trim();
      const start = String(body.start || "");
      let end = String(body.end || "");
      if (!title || !start) { res.status(400).json({ error: "missing_title_or_start" }); return; }
      if (!end) end = new Date(new Date(start).getTime() + 60 * 60 * 1000).toISOString();
      const timeZone = String(body.timeZone || "Asia/Aden");
      const payload = {
        summary: title,
        description: String(body.description || ""),
        start: { dateTime: start, timeZone },
        end: { dateTime: end, timeZone }
      };
      const r = await calFetch("events", token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (!r.ok) { res.status(502).json({ error: "calendar_create_failed", status: r.status }); return; }
      const j = await r.json();
      res.status(200).json({ created: true, id: j.id });
      return;
    }

    res.status(400).json({ error: "unknown_action" });
  } catch (e) {
    res.status(502).json({ error: "calendar_unreachable" });
  }
};
