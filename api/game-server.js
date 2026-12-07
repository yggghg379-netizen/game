const http = require("http");
const crypto = require("crypto");
const { WebSocketServer, WebSocket } = require("ws");

const REDIS_URL = process.env.PINKORI_KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const REDIS_TOKEN = process.env.PINKORI_KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

const ROOM_LIMIT = 50;
const PLAYER_TTL_SECONDS = 25;
const ACCOUNT_SESSION_TTL_SECONDS = 30;
const ACCOUNT_SESSION_CHECK_MS = 1000;
const PLAYER_TTL_MS = PLAYER_TTL_SECONDS * 1000;
const SNAPSHOT_INTERVAL_MS = 700;
const MAX_MESSAGE_BYTES = 8192;
const rooms = new Map();

const server = http.createServer((req, res) => {
  res.statusCode = 404;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify({ error: "Not found. Use the WebSocket endpoint." }));
});

const wss = new WebSocketServer({
  server,
  path: "/api/game-server",
  maxPayload: MAX_MESSAGE_BYTES
});

function send(socket, payload) {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

function validId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(value);
}

function cleanName(value) {
  if (typeof value !== "string") return "PINKORI Player";
  const name = value.replace(/[<>\u0000-\u001F]/g, "").trim().slice(0, 30);
  return name || "PINKORI Player";
}

function redisKey(roomId, suffix) {
  return "pinkori:multiplayer:room:" + roomId + ":" + suffix;
}

function accountSessionKey(accountId) {
  return "pinkori:multiplayer:account-session:" + crypto.createHash("sha256").update(accountId).digest("hex");
}

async function releaseAccountSession(key, sessionId) {
  if (!key || !sessionId) return;
  try {
    await redis(["EVAL", "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end", "1", key, sessionId]);
  } catch (error) {
    console.error("PINKORI account session cleanup failed:", error);
  }
}

async function refreshAccountSession(player) {
  // A missing/expired key is not proof that another device took over.
  // Reclaim it atomically when it is empty; reject only a different active token.
  const script = "local current = redis.call('GET', KEYS[1]); " +
    "if current == ARGV[1] then return redis.call('EXPIRE', KEYS[1], ARGV[2]); end; " +
    "if not current then local created = redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2], 'NX'); " +
    "if created then return 1; end; end; return 0";
  return redis(["EVAL", script, "1", player.accountSessionKey, player.sessionId, String(ACCOUNT_SESSION_TTL_SECONDS)]);
}

async function redis(command) {
  if (!REDIS_URL || !REDIS_TOKEN) throw new Error("Redis is not configured");
  const response = await fetch(REDIS_URL, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + REDIS_TOKEN,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(command)
  });
  const payload = await response.json();
  if (!response.ok || payload.error) throw new Error("Redis command failed");
  return payload.result;
}

async function redisPipeline(commands) {
  if (!REDIS_URL || !REDIS_TOKEN) throw new Error("Redis is not configured");
  const response = await fetch(REDIS_URL.replace(/\/$/, "") + "/pipeline", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + REDIS_TOKEN,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(commands)
  });
  const payload = await response.json();
  if (!response.ok || !Array.isArray(payload) || payload.some(item => item.error)) {
    throw new Error("Redis pipeline failed");
  }
  return payload.map(item => item.result);
}

function sanitizeState(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const state = {};
  for (const key of ["x", "y", "z", "rotation", "rotationX", "rotationY", "rotationZ"]) {
    const number = Number(value[key]);
    if (Number.isFinite(number) && Math.abs(number) <= 1000000) state[key] = number;
  }
  if (typeof value.animation === "string") {
    state.animation = value.animation.slice(0, 32);
  }
  if (typeof value.action === "string") {
    state.action = value.action.slice(0, 32);
  }
  return state;
}

async function writePlayer(player) {
  const now = Date.now();
  const presenceKey = redisKey(player.roomId, "presence");
  const playerKey = redisKey(player.roomId, "player:" + player.id);
  await redisPipeline([
    ["SET", playerKey, JSON.stringify({
      id: player.id,
      name: player.name,
      discordId: player.discordId || "",
      avatar: player.avatar || "",
      state: player.state,
      updatedAt: now
    }), "EX", String(PLAYER_TTL_SECONDS)],
    ["ZADD", presenceKey, String(now), player.id],
    ["ZREMRANGEBYSCORE", presenceKey, "-inf", String(now - PLAYER_TTL_MS)]
  ]);
}

async function removePlayer(player) {
  try {
    await redisPipeline([
      ["DEL", redisKey(player.roomId, "player:" + player.id)],
      ["ZREM", redisKey(player.roomId, "presence"), player.id]
    ]);
  } catch (error) {
    console.error("PINKORI player cleanup failed:", error);
  }
}

async function getRoomSnapshot(roomId) {
  const now = Date.now();
  const presenceKey = redisKey(roomId, "presence");
  const ids = await redisPipeline([
    ["ZREMRANGEBYSCORE", presenceKey, "-inf", String(now - PLAYER_TTL_MS)],
    ["ZRANGE", presenceKey, "0", String(ROOM_LIMIT - 1)]
  ]);
  const playerIds = Array.isArray(ids[1]) ? ids[1] : [];
  if (!playerIds.length) return [];

  const records = await redisPipeline(playerIds.map(id => [
    "GET", redisKey(roomId, "player:" + id)
  ]));

  return records.map(raw => {
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (_) { return null; }
  }).filter(Boolean);
}

async function broadcastRoom(roomId) {
  const room = rooms.get(roomId);
  if (!room || room.sockets.size === 0) return;

  try {
    const players = await getRoomSnapshot(roomId);
    const message = JSON.stringify({
      type: "room:snapshot",
      roomId,
      players,
      serverTime: Date.now()
    });
    for (const socket of room.sockets) {
      if (socket.readyState === WebSocket.OPEN) socket.send(message);
    }
  } catch (error) {
    console.error("PINKORI room sync failed:", error);
    // A temporary Redis snapshot failure is recoverable. Keep sockets connected
    // and let the next snapshot poll retry instead of forcing clients into Error 279.
  }
}

async function pollRooms() {
  for (const [roomId, room] of rooms) {
    if (!room.sockets.size) continue;
    await broadcastRoom(roomId);
  }
}

const pollTimer = setInterval(() => {
  pollRooms().catch(error => console.error("PINKORI multiplayer polling failed:", error));
}, SNAPSHOT_INTERVAL_MS);
if (typeof pollTimer.unref === "function") pollTimer.unref();

wss.on("connection", async (socket, request) => {
  const url = new URL(request.url, "https://pinkori-game.vercel.app");
  const roomId = url.searchParams.get("roomId") || "";
  if (!validId(roomId)) {
    send(socket, { type: "server:error", code: "INVALID_ROOM", message: "A valid roomId is required." });
    return socket.close(1008, "Invalid room");
  }
  if (!REDIS_URL || !REDIS_TOKEN) {
    send(socket, { type: "server:error", code: "SERVER_NOT_CONFIGURED", message: "Game server storage is not configured." });
    return socket.close(1011, "Server not configured");
  }

  const room = rooms.get(roomId) || { sockets: new Set() };
  rooms.set(roomId, room);

  const player = {
    id: crypto.randomUUID().replace(/-/g, ""),
    roomId,
    name: cleanName(url.searchParams.get("name")),
    discordId: /^[0-9]{17,20}$/.test(url.searchParams.get("discordId") || "") ? url.searchParams.get("discordId") : "",
    accountId: /^[A-Za-z0-9_-]{20,100}$/.test(url.searchParams.get("accountId") || "") ? url.searchParams.get("accountId") : "",
    avatar: /^[A-Za-z0-9_]{1,128}$/.test(url.searchParams.get("avatar") || "") ? url.searchParams.get("avatar") : "",
    state: {},
    sessionId: crypto.randomUUID().replace(/-/g, ""),
    accountSessionKey: accountSessionKey(
      /^[0-9]{17,20}$/.test(url.searchParams.get("discordId") || "")
        ? "discord:" + url.searchParams.get("discordId")
        : /^[A-Za-z0-9_-]{20,100}$/.test(url.searchParams.get("accountId") || "")
          ? "local:" + url.searchParams.get("accountId")
          : "unidentified:" + crypto.randomUUID()
    )
  };
  socket.pinkoriPlayer = player;
  socket.messageWindowStarted = Date.now();
  socket.messageCount = 0;
  room.sockets.add(socket);

  try {
    const capacity = await redisPipeline([
      ["ZREMRANGEBYSCORE", redisKey(roomId, "presence"), "-inf", String(Date.now() - PLAYER_TTL_MS)],
      ["ZCARD", redisKey(roomId, "presence")]
    ]);
    if (Number(capacity[1]) >= ROOM_LIMIT) {
      room.sockets.delete(socket);
      if (!room.sockets.size) rooms.delete(roomId);
      send(socket, { type: "server:error", code: "ROOM_FULL", message: "This game room is full." });
      return socket.close(1013, "Room full");
    }

    // Claim the account session atomically. Never overwrite another live session:
    // doing so would evict the first player instead of rejecting the duplicate login.
    const claimedSession = await redis([
      "SET", player.accountSessionKey, player.sessionId,
      "EX", String(ACCOUNT_SESSION_TTL_SECONDS), "NX"
    ]);
    if (claimedSession !== "OK") {
      room.sockets.delete(socket);
      if (!room.sockets.size) rooms.delete(roomId);
      send(socket, {
        type: "server:error",
        code: "ACCOUNT_ALREADY_PLAYING",
        errorCode: 276,
        message: "This account is already playing on another device."
      });
      socket.close(4001, "Account already playing on another device");
      return;
    }

    await writePlayer(player);
    socket.accountSessionTimer = setInterval(async () => {
      if (socket.readyState !== WebSocket.OPEN) return;
      try {
        const stillOwnsSession = await refreshAccountSession(player);
        if (!Number(stillOwnsSession)) {
          send(socket, { type: "server:error", code: "ACCOUNT_ALREADY_PLAYING", errorCode: 276, message: "This account is already playing on another device." });
          socket.close(4001, "Account already playing on another device");
        }
      } catch (error) {
        console.error("PINKORI account session check failed:", error);
      }
    }, ACCOUNT_SESSION_CHECK_MS);
    if (typeof socket.accountSessionTimer.unref === "function") socket.accountSessionTimer.unref();
    send(socket, {
      type: "server:ready",
      roomId,
      playerId: player.id,
      playerName: player.name,
      maxPlayers: ROOM_LIMIT,
      reconnectAfterSeconds: 240
    });
    await broadcastRoom(roomId);
  } catch (error) {
    console.error("PINKORI player join failed:", error);
    await releaseAccountSession(player.accountSessionKey, player.sessionId);
    send(socket, { type: "server:error", code: "STORAGE_UNAVAILABLE", message: "Temporary game storage failure. Retrying connection." });
    socket.close(1011, "Join failed");
    room.sockets.delete(socket);
    return;
  }

  socket.on("message", async raw => {
    const now = Date.now();
    if (now - socket.messageWindowStarted >= 1000) {
      socket.messageWindowStarted = now;
      socket.messageCount = 0;
    }
    socket.messageCount += 1;
    if (socket.messageCount > 30) {
      send(socket, { type: "server:error", code: "RATE_LIMITED", message: "Too many updates." });
      return;
    }

    let message;
    try { message = JSON.parse(raw.toString()); } catch (_) { return; }
    if (!message || typeof message !== "object") return;

    if (message.type === "chat:send") {
      const text = String(message.text || "").replace(/[\\u0000-\\u001F\\u007F]/g, " ").trim().slice(0, 180);
      if (!text) return;
      const chatNow = Date.now();
      if (socket.pinkoriChatLastSent && chatNow - socket.pinkoriChatLastSent < 700) return;
      socket.pinkoriChatLastSent = chatNow;
      const packet = JSON.stringify({
        type: "chat:message",
        roomId,
        playerId: player.id,
        name: player.name,
        text,
        timestamp: chatNow
      });
      for (const peer of room.sockets) {
        if (peer.readyState === WebSocket.OPEN) peer.send(packet);
      }
      return;
    }

    if (message.type === "player:update") {
      player.state = sanitizeState(message.state);
      try {
        await writePlayer(player);
      } catch (error) {
        console.error("PINKORI player update failed:", error);
        // Player state writes are retried by subsequent updates/heartbeats; do not
        // disconnect the player for a transient Redis write failure.
      }
    } else if (message.type === "player:ping") {
      try {
        const refreshed = await refreshAccountSession(player);
        if (!Number(refreshed)) {
          send(socket, { type: "server:error", code: "ACCOUNT_ALREADY_PLAYING", errorCode: 276, message: "This account is already playing on another device." });
          socket.close(4001, "Account already playing on another device");
          return;
        }
        await writePlayer(player);
      } catch (_) {}
      send(socket, { type: "server:pong", serverTime: Date.now() });
    }
  });

  socket.on("close", async () => {
    if (socket.accountSessionTimer) clearInterval(socket.accountSessionTimer);
    room.sockets.delete(socket);
    await releaseAccountSession(player.accountSessionKey, player.sessionId);
    await removePlayer(player);
    if (!room.sockets.size) rooms.delete(roomId);
    else await broadcastRoom(roomId);
  });

  socket.on("error", error => {
    console.error("PINKORI WebSocket client error:", error);
  });
});

wss.on("error", error => {
  console.error("PINKORI WebSocket server error:", error);
});

module.exports = server;
