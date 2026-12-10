module.exports = async (req, res) => {
  const id = String((req.query && req.query.id) || "").trim();
  if (!id) { res.status(400).json({ error: "missing_id" }); return; }
  res.status(200).json({ ok: true, id: id });
};
