const REDIS_URL = process.env.PINKORI_KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const REDIS_TOKEN = process.env.PINKORI_KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Access-Control-Allow-Origin", "*");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }

  if (!REDIS_URL || !REDIS_TOKEN) {
    return res.status(503).json({
      ok: false,
      configured: false,
      server: "PINKORI Multiplayer",
      error: "Upstash Redis environment variables are missing."
    });
  }

  try {
    const response = await fetch(REDIS_URL, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + REDIS_TOKEN,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(["PING"])
    });
    const payload = await response.json();

    if (!response.ok || payload.error || payload.result !== "PONG") {
      throw new Error("Redis ping failed");
    }

    return res.status(200).json({
      ok: true,
      configured: true,
      connected: true,
      server: "PINKORI Multiplayer",
      transport: "WebSocket",
      storage: "Upstash Redis"
    });
  } catch (error) {
    console.error("PINKORI game server health check:", error);
    return res.status(502).json({
      ok: false,
      configured: true,
      connected: false,
      server: "PINKORI Multiplayer",
      error: "Upstash Redis connection failed."
    });
  }
};
