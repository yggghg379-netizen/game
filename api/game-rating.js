const crypto = require("crypto");

const REDIS_URL = process.env.PINKORI_KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const REDIS_TOKEN = process.env.PINKORI_KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const ALLOWED_ORIGINS = [
  "https://pinkori-open-game-detals.vercel.app",
  "https://open-game-detals.vercel.app"
];

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}
function redisKey(gameId, suffix) {
  return "pinkori:game-rating:" + gameId + ":" + suffix;
}
async function redis(command) {
  if (!REDIS_URL || !REDIS_TOKEN) throw new Error("Redis is not configured");
  const response = await fetch(REDIS_URL, {
    method: "POST",
    headers: { Authorization: "Bearer " + REDIS_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify(command)
  });
  const payload = await response.json();
  if (!response.ok || payload.error) throw new Error("Redis request failed");
  return payload.result;
}
async function identify(token) {
  if (!/^[A-Za-z0-9_-]{30,100}$/.test(token)) return null;
  const hash = crypto.createHash("sha256").update(token).digest("hex");
  const raw = await redis(["GET", "pinkori:api-session:" + hash]);
  if (!raw) return null;
  const session = JSON.parse(raw);
  const discordId = String(session.discordId || "");
  if (!/^\d{15,22}$/.test(discordId)) return null;
  const banRaw = await redis(["GET", "pinkori:moderation:ban:" + discordId]);
  if (banRaw) {
    const ban = JSON.parse(banRaw);
    if (!ban.expiresAt || Date.parse(ban.expiresAt) > Date.now()) {
      const error = new Error("This PINKORI account is banned.");
      error.statusCode = 403;
      throw error;
    }
    await redis(["DEL", "pinkori:moderation:ban:" + discordId]);
  }
  return discordId;
}

module.exports = async function handler(req, res) {
  const origin = String(req.headers.origin || "");
  if (origin && !ALLOWED_ORIGINS.includes(origin)) return send(res, 403, { error: "Origin is not allowed." });
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  if (req.method === "OPTIONS") { res.statusCode = 204; return res.end(); }
  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST, OPTIONS");
    return send(res, 405, { error: "Method not allowed." });
  }

  const gameId = String(req.query && req.query.gameId || "").trim();
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(gameId)) return send(res, 400, { error: "A valid gameId is required." });
  const tokenHeader = String(req.headers.authorization || "");
  const token = tokenHeader.startsWith("Bearer ") ? tokenHeader.slice(7).trim() : "";

  try {
    let discordId = null;
    if (token) {
      discordId = await identify(token);
      if (!discordId && req.method === "POST") return send(res, 401, { error: "Sign in with Discord to rate games." });
    } else if (req.method === "POST") {
      return send(res, 401, { error: "Sign in with Discord to rate games." });
    }

    const votesKey = redisKey(gameId, "votes");
    const countsKey = redisKey(gameId, "counts");
    if (req.method === "GET") {
      const result = await redis(["HMGET", countsKey, "like", "dislike"]);
      const likes = Number(result && result[0] || 0);
      const dislikes = Number(result && result[1] || 0);
      const myVote = discordId ? await redis(["HGET", votesKey, discordId]) : null;
      const total = likes + dislikes;
      return send(res, 200, {
        gameId, likes, dislikes, votes: total,
        rating: total ? Math.round((likes / total) * 100) : null,
        myVote: myVote === "like" || myVote === "dislike" ? myVote : null
      });
    }

    const body = req.body && typeof req.body === "object" ? req.body : {};
    const vote = String(body.vote || "");
    if (!["like", "dislike"].includes(vote)) return send(res, 400, { error: "Vote must be like or dislike." });
    const script = [
      "local old = redis.call('HGET', KEYS[1], ARGV[1]);",
      "if old == ARGV[2] then",
      "  return {tonumber(redis.call('HGET', KEYS[2], 'like') or '0'), tonumber(redis.call('HGET', KEYS[2], 'dislike') or '0'), old};",
      "end;",
      "if old == 'like' or old == 'dislike' then redis.call('HINCRBY', KEYS[2], old, -1); end;",
      "redis.call('HSET', KEYS[1], ARGV[1], ARGV[2]);",
      "redis.call('HINCRBY', KEYS[2], ARGV[2], 1);",
      "return {tonumber(redis.call('HGET', KEYS[2], 'like') or '0'), tonumber(redis.call('HGET', KEYS[2], 'dislike') or '0'), ARGV[2]};"
    ].join(" ");
    const result = await redis(["EVAL", script, "2", votesKey, countsKey, discordId, vote]);
    const likes = Number(result[0] || 0);
    const dislikes = Number(result[1] || 0);
    const total = likes + dislikes;
    return send(res, 200, {
      gameId, likes, dislikes, votes: total,
      rating: total ? Math.round((likes / total) * 100) : null,
      myVote: result[2] || vote
    });
  } catch (error) {
    console.error("PINKORI game rating API:", error);
    return send(res, error.statusCode || 503, {
      error: error.statusCode === 403 ? error.message : "Game rating is temporarily unavailable."
    });
  }
};