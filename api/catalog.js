const CATALOG_SOURCE = "https://pinkoristudio.vercel.app/api/public-experiences";
const FALLBACK_IMAGE = "https://pinkori-cdn.vercel.app/logogame.png";

function resolveImage(value) {
  if (value && typeof value === "object") {
    value = value.url || value.src || value.href || value.downloadURL || value.downloadUrl || value.path || "";
  }
  if (typeof value !== "string") return "";
  value = value.trim();
  if (!value) return "";
  if (/^(data:|blob:|https?:\/\/)/i.test(value)) return value;
  if (value.startsWith("//")) return "https:" + value;
  try { return new URL(value, "https://pinkoristudio.vercel.app/").href; }
  catch (_) { return ""; }
}

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("X-Content-Type-Options", "nosniff");

  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET, OPTIONS");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }

  try {
    const response = await fetch(CATALOG_SOURCE, { method: "GET", headers: { Accept: "application/json" }, cache: "no-store" });
    if (!response.ok) throw new Error("Studio catalog returned HTTP " + response.status);
    const payload = await response.json();
    const experiences = Array.isArray(payload.experiences) ? payload.experiences : [];
    const normalized = experiences.map(game => {
      const candidates = [
        game && game.image, game && game.imageUrl, game && game.imageURL, game && game.image_url,
        game && game.thumbnail, game && game.thumbnailUrl, game && game.thumbnail_url,
        game && game.icon, game && game.iconUrl, game && game.icon_url,
        game && game.gameImage, game && game.gameImageUrl, game && game.cover
      ];
      let image = "";
      for (const candidate of candidates) {
        image = resolveImage(candidate);
        if (image) break;
      }
      return { ...game, image: image || FALLBACK_IMAGE };
    });
    return res.status(200).json({ ...payload, experiences: normalized });
  } catch (error) {
    console.error("PINKORI game catalog proxy failed:", error);
    return res.status(502).json({ ok: false, experiences: [], error: "Game catalog is temporarily unavailable." });
  }
};
