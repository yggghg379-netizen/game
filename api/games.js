const OWNER = "yggghg379-netizen";
const REPO = "game";
const FILE_PATH = "games.json";
const API_URL = `https://api.github.com/repos/${OWNER}/${REPO}/contents/${FILE_PATH}`;

function json(res, status = 200) {
  return new Response(JSON.stringify(res), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

export default async function handler(req, res) {
  const method = req.method;
  if (method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, PUT, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Admin-Key");
    return res.status(204).end();
  }
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, PUT, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Admin-Key");

  const token = process.env.GITHUB_TOKEN;
  if (!token) return res.status(503).json({ error: "GITHUB_TOKEN is not configured in Vercel." });

  const githubHeaders = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28"
  };

  try {
    const currentResponse = await fetch(API_URL, { headers: githubHeaders });
    if (!currentResponse.ok) {
      const details = await currentResponse.text();
      return res.status(502).json({ error: "Cannot read games.json from GitHub.", details });
    }
    const current = await currentResponse.json();
    const decoded = Buffer.from(current.content.replace(/\n/g, ""), "base64").toString("utf8");
    const games = JSON.parse(decoded || "[]");

    if (method === "GET") return res.status(200).json({ games });

    if (method !== "PUT") return res.status(405).json({ error: "Method not allowed." });
    if (!process.env.ADMIN_KEY || req.headers["x-admin-key"] !== process.env.ADMIN_KEY) {
      return res.status(401).json({ error: "Invalid admin key." });
    }

    const nextGames = req.body && req.body.games;
    if (!Array.isArray(nextGames)) return res.status(400).json({ error: "Expected { games: [] }." });
    const ids = new Set();
    for (const game of nextGames) {
      if (!game || typeof game.id !== "string" || !game.id.trim()) return res.status(400).json({ error: "Every game needs an id." });
      if (ids.has(game.id)) return res.status(400).json({ error: "Game IDs must be unique." });
      ids.add(game.id);
      if (typeof game.title !== "string" || !game.title.trim()) return res.status(400).json({ error: "Every game needs a title." });
      if (typeof game.description !== "string") return res.status(400).json({ error: "Every game needs a description." });
    }

    const updated = await fetch(API_URL, {
      method: "PUT",
      headers: { ...githubHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "Update PINKORI games catalog",
        sha: current.sha,
        content: Buffer.from(JSON.stringify(nextGames, null, 2) + "\n", "utf8").toString("base64")
      })
    });
    const result = await updated.json();
    if (!updated.ok) return res.status(502).json({ error: "GitHub could not save the catalog.", details: result.message || result });
    return res.status(200).json({ saved: true, count: nextGames.length, commit: result.commit && result.commit.sha });
  } catch (error) {
    return res.status(500).json({ error: "Catalog API failed.", details: String(error) });
  }
}
