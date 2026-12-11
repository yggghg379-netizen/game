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

function normalizeModerationText(value) {
  const confusables = {
    "а":"a","б":"b","в":"v","г":"g","д":"d","е":"e","ё":"e","ж":"zh","з":"z","и":"i","й":"i","к":"k","л":"l","м":"m","н":"h","о":"o","п":"p","р":"p","с":"c","т":"t","у":"y","ф":"f","х":"x","ц":"c","ч":"ch","ш":"sh","щ":"shch","ъ":"","ы":"y","ь":"","э":"e","ю":"yu","я":"ya",
    "і":"i","ї":"i","є":"e","ґ":"g","ѕ":"s","һ":"h","ӏ":"l",
    "α":"a","β":"b","ϲ":"c","ε":"e","ι":"i","κ":"k","ο":"o","ρ":"p","τ":"t","υ":"y","χ":"x","ν":"v","ⅼ":"l",
    "ա":"a","ս":"u","ո":"h","օ":"o","ր":"p","ց":"g"
  };
  const leet = {"0":"o","1":"i","!":"i","|":"i","3":"e","4":"a","@":"a","5":"s","$":"s","7":"t","8":"b","9":"g","2":"z"};
  let normalized = "";
  for (const raw of String(value || "").normalize("NFKD").toLowerCase()) {
    if (/\p{M}/u.test(raw) || /[\u00AD\u034F\u061C\u115F-\u1160\u17B4-\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFE00-\uFE0F\uFEFF\u{E0100}-\u{E01EF}]/u.test(raw)) continue;
    if (Object.prototype.hasOwnProperty.call(leet, raw)) normalized += leet[raw];
    else if (Object.prototype.hasOwnProperty.call(confusables, raw)) normalized += confusables[raw];
    else if (/[a-z]/.test(raw)) normalized += raw;
  }
  // Ignore separator-based evasions and collapse repeated letters.
  return normalized.replace(/(.)\1+/g, "$1");
}

function moderationEditDistance(a, b, limit) {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let previous = Array.from({length: b.length + 1}, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + cost);
      if (current[j] < rowMin) rowMin = current[j];
    }
    if (rowMin > limit) return limit + 1;
    previous = current;
  }
  return previous[b.length];
}
function moderationHasBlockedWord(normalized, blocked) {
  for (const rawWord of blocked) {
    const word = normalizeModerationText(rawWord);
    if (!word) continue;
    if (normalized.includes(word)) return true;
    // Fuzzy matching catches small deliberate spelling changes, not just separators.
    if (word.length < 5) continue;
    const tolerance = word.length >= 10 ? 2 : 1;
    const minLength = Math.max(1, word.length - tolerance);
    const maxLength = word.length + tolerance;
    for (let start = 0; start < normalized.length; start++) {
      for (let size = minLength; size <= maxLength && start + size <= normalized.length; size++) {
        if (moderationEditDistance(word, normalized.slice(start, start + size), tolerance) <= tolerance) return true;
      }
    }
  }
  return false;
}

function messageModerationError(value) {
  const text = String(value || "").trim();
  if (Array.from(text).length > 70) return "message_too_long_70";
  const normalized = normalizeModerationText(text);
  const blocked = ["fuck","shit","bitch","asshole","bastard","dick","cock","cunt","motherfucker","pussy","slut","whore","bullshit","fucker","fucking","arse","crap","damn","dumbass","jackass","prick","wanker","twat","idiot","moron","retard","бля","бляд","сука","сук","хуй","хуе","хуё","пизд","еба","ебл","ебу","ёбан","мудил","мудак","гандон","залуп","долбо","нахуй","охуе","пидор","пидар","шлюх","дроч","говн","дерьм","сволоч","твар","урод","кретин","дебил","идиот","жоп","мраз","чмо","падл","fuckface","fucked","motherfuck","sonofabitch","bullshitter","shithead","shitty","dipshit","dickhead","dickwad","dickface","cockhead","cocksucker","ballsack","bollocks","bugger","screw you","screwed","suck my","fag","faggot","nigger","nigga","retarded","loser","scumbag","douche","douchebag","jerkoff","wank","tosser","twatwaffle","piss","pissed","piss off","pisshead","блядина","блядство","блядский","блядская","блядское","блядские","блядовать","бляха","блямба","беспизды","ебанат","ебанутый","ебанутая","ебанутые","ебануться","ебанул","ебанула","ебанули","ебучий","ебучая","ебучее","ебучие","ебучка","еблан","ебланка","ебарь","ебаторий","заебал","заебала","заебали","заебись","наебал","наебала","наебать","наебываю","поебать","выебал","выебать","выебон","доебался","доебалась","отъебись","отъебал","отъебалась","уебан","уебок","уёбок","уебища","уебище","пиздец","пиздеть","пиздишь","пиздит","пиздёж","пиздеж","пиздобол","пиздоболы","пизданутый","пизданутая","пиздюк","пиздюлина","пиздюлей","пиздюлить","пиздюки","хуесос","хуесосить","хуеплет","хуеплёт","хуемразь","хуила","хуйнуть","хуйня","хуйло","хуяк","хуячить","хуевый","хуёвый","хуевая","хуёвaя","хуевое","хуёвое","хуевые","хуёвые","охуеть","охуенно","охуенный","охуенная","охренеть","сучара","сучка","сучье","сучьё","сучонок","сукин","сукины","сукин сын","манда","мандеть","мандюк","мандовошка","залупень","залупоглазый","елда","елдак","хер","хрен","херовый","херово","херня","херота","хер знает","говнюк","говнючий","говнистый","говняный","говноед","говноедка","дерьмоед","дерьмовый","дерьмово","дерьмецо","жопошник","жопа мира","мудачье","мудозвон","мудень","мудила","мудозвоны","долбоеб","долбоёб","долбоебка","долбоёбка","долбоебский","долбоёбский","долбанутый","долбанутая","пидорас","пидораска","пидорасина","пидр","пидрила","педик","гомик","чурка","чурбан","хач","хачик","шлюшка","проститутка","потаскуха","блядюга","сученыш","сучёныш","ублюдок","ублюдская","ублюдочный","выблядок","мразота","мразина","сволочь","сволочи","тварина","тварьё","скотина","скот","паскуда","падонок","падла","мразь","гнида","ничтожество","уродина","дебилойд","дебилоид","кретиноид","идиотина","имбецил","баран","козел","козёл","козлина","ссыкло","ссыкун","ссыкуха","засранец","засранка","засранешь","обосрал","обосралась","обосраться","обоссы","срать","сру","насрал","насрать","пердеж","пердёж","пердеть","пердун","пердунья","motherfucking","motherfuckers","fuckwit","fuckface","fuckhead","fuck off","fucked up","shitfuck","shitface","shitbag","bullshitter","asshat","asswipe","dumbfuck","dipfuck","cockface","cocks","cuntface","cumshot","cumslut","jack-off","jerkoff","wankstain","bellend","bollock","arsehole","tosspot","retardation","spastic","блядю","блядовать","блядская","блядское","блядские","блядский","блят","блятство","блядина","блядун","блядунья","ебаный","ебаная","ебаное","ебаные","еб твою","ёб","ёбан","ёбнутый","ёбнутая","ёбнутое","ёбнутые","заеб","заёб","наеб","наёб","наебать","наебал","наебала","выеб","выёб","выебать","выебал","доеб","доёб","отъеб","отъёб","уеб","уёб","уебан","уёбан","пизда","пиздец","пиздеть","пиздёж","пиздеж","пиздоболка","пизданутый","пизданутая","хуи","хуя","хуе","хуё","хуйня","хуйло","хуесос","хуеплет","хуеплёт","хуемразь","хуила","хуйнуть","хуяк","хуячить","хуевый","хуёвый","хуевая","хуевое","хуёвое","хуевые","хуёвые","охуеть","охуенно","охуенный","охуенная","суки","сучка","сучара","сучье","сучьё","сучонок","сукин","сукины","сучий","сучья","мудаки","мудила","мудозвон","мудень","мудозвоны","долбоебка","долбоёбка","долбоебский","долбоёбский","долбанутый","долбанутая","пидораска","пидр","пидрила","пидорок","шлюшки","шлюшка","потаскуха","блядюга","говнюк","говнючий","говнистый","говняный","говноед","дерьмоед","дерьмовый","дерьмово","жопошник","засранец","засранка","обосрал","обосраться","насрать","пердеть","пердун","ублюдок","выблядок","мразота","сволочь","тварь","паскуда","гнида","уродина","дебилоид","кретиноид","имбецил","ссыкло","ссыкун","shadfkn","шаман","шаманы","шаманка","шаманки","шаманство","шаманить","шаманский","шаманская","шаманское","шаманские","бляха","блямба","блядота","блядский","блядская","блядское","блядские","ебучесть","ебануть","ебануться","ёбнуть","ёбнуться","нахуя","похуй","похер","похрен","хуйня","херня","хреново","хреновый","уёбище","уебище","уёбан","уебан","пидорас","пидорасина","пидор","пидар","пидр","пидрила","пидораска","гомосек","ниггер","нигер","niglet","n1gger","n1gga","fuk","fux","phuck","fck","sh1t","sht","b1tch","biatch","a$hole","azzhole","d1ck","d!ck","c0ck","wh0re","ret4rd","kys","kill yourself","go die","сдохни","убейся","убей себя","чтоб ты сдох","тупая мразь","конченый ублюдок","конченая тварь","сын шлюхи","сын бляди","еб твою мать","ёб твою мать","go kill yourself","kill urself","k y s","i hope you die","hope u die","you should die","go die loser","drop dead","die in a fire","сдохни уже","лучше сдохни","иди умри","тебе место в могиле","чтоб ты умер","чтоб ты умерла","желаю смерти","убейся об стену","выпей яд","rape you","i will rape you","sexual assault","molest you","насиловать тебя","я тебя изнасилую","изнасилую тебя","домогательство","you are worthless","nobody wants you","no one likes you","waste of space","piece of shit","human garbage","worthless trash","ты ничтожество","ты никому не нужен","ты никому не нужна","никому ты не нужен","никому ты не нужна","ты ошибка природы","ты мусор","f u c k","f.u.c.k","s h i t","b.i.t.c.h","f@ggot","fa66ot","f4ggot","n1gg3r","n!gger","n!gga","ni99a","ni99er","nigg4","ph1ck","phuk","fucc","f*ck","sh!t","sh1tty","b!tch","b!tchass","a55hole","d!ckhead","c0cksucker","wh0r3","sl*ut","п и з д е ц","п-и-з-д-е-ц","п.и.з.д.е.ц","х*й","х**","п*зда","б*я","е*ать","е6ать","п0шёл нах","пошел нaхуй","еб@ть","ёб@ный","пизд@","хyй","xyй","cyka","су4ка","пид0р","п1дор","6лядь","бл9дь","муд@к","д0лбоёб","идиот конченый","тупой ублюдок","тупая сука","грязная шлюха","соси член","отсоси","соси хуй","пошел на хуй","пошла на хуй","heil hitler","white power","gas the jews","gas all jews","racial purity","white supremacist","blood and soil","да здравствует расизм","убить всех евреев","убить всех мусульман","убить всех черных","убить всех украинцев","убить всех русских","i will find you","i know where you live","i am coming for you","you deserve to be raped","i will hurt you","i will kill you","я найду тебя","я знаю где ты живешь","я знаю где ты живёшь","я тебя убью","я тебя покалечу","я причиню тебе боль","тебя надо убить","send nudes","show me your tits","show me your ass","send me naked pics","мне нужны твои нюдсы","пришли голые фото","покажи сиськи","разденься для меня"];
  return moderationHasBlockedWord(normalized, blocked) ? "message_failed_moderation" : "";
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
    ["ZRANGE", presenceKey, "0", "-1"]
  ]);
  const playerIds = Array.isArray(ids[1]) ? ids[1] : [];
  if (!playerIds.length) return [];

  const records = await redisPipeline(playerIds.map(id => [
    "GET", redisKey(roomId, "player:" + id)
  ]));

  return records.map(raw => {
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (_) { return null; }
  }).filter(player =>
    player &&
    typeof player.id === "string" &&
    Number.isFinite(Number(player.updatedAt)) &&
    Number(player.updatedAt) > now - PLAYER_TTL_MS
  ).sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt)).slice(0, ROOM_LIMIT);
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
      playerCount: players.length,
      maxPlayers: ROOM_LIMIT,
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
      const text = String(message.text || "").replace(/[\u0000-\u001F\u007F]/g, " ").trim();
      if (!text) return;
      const moderationError = messageModerationError(text);
      if (moderationError === "message_too_long_70") {
        send(socket, { type: "server:error", code: "CHAT_TOO_LONG", message: "Message cannot exceed 70 characters." });
        return;
      }
      if (moderationError) {
        send(socket, { type: "server:error", code: "CHAT_MODERATION", message: "Message did not pass chat moderation." });
        return;
      }
      const chatNow = Date.now();
      socket.pinkoriChatSentAt = (socket.pinkoriChatSentAt || []).filter(time => chatNow - time < 10000);
      if (socket.pinkoriChatSentAt.length >= 8) {
        send(socket, { type: "server:error", code: "CHAT_RATE_LIMITED", message: "Too many messages. Wait a few seconds." });
        return;
      }
      if (socket.pinkoriChatSentAt.length && chatNow - socket.pinkoriChatSentAt[socket.pinkoriChatSentAt.length - 1] < 700) return;
      socket.pinkoriChatSentAt.push(chatNow);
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
