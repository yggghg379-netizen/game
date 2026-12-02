# PINKORI Games Catalog and Multiplayer Server

This repository hosts the public PINKORI game catalog and the realtime multiplayer room server used by PINKORI game clients.

## Public game catalog

- The catalog is the root `index.html` page.
- Public games are loaded from PINKORI Studio at `https://pinkoristudio.vercel.app/api/public-experiences`.
- The Web Client and Mobile Client can read the catalog without exposing server credentials.

## Multiplayer server

The server runs on Vercel Functions with Fluid Compute and WebSocket support. Upstash Redis stores player presence and the latest player state, so players connected to different function instances can still see the same room state.

### Required Vercel environment variables

Configure these in the Vercel project connected to this repository:

- `PINKORI_KV_REST_API_URL`
- `PINKORI_KV_REST_API_TOKEN`

The server also accepts the existing Upstash names `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`. Use the same existing PINKORI Upstash database. Do not create a new database. Never put the token in browser code.

### Endpoints

- `GET /api/game-health` checks whether the server can reach Upstash Redis.
- `wss://pinkori-game.vercel.app/api/game-server?roomId=EXPERIENCE_ID&name=Player` opens a multiplayer room.

The server assigns a temporary player ID, keeps presence for 25 seconds after the last update, and supports up to 50 active players per room in this initial version. WebSocket connections are expected to reconnect periodically; clients should reconnect with backoff and request a fresh room snapshot.

### Browser client SDK

The browser helper is available at `/multiplayer-client.js`:

```html
<script src="https://pinkori-game.vercel.app/multiplayer-client.js"></script>
<script>
  const multiplayer = new PinkoriMultiplayer({
    roomId: "EXPERIENCE_ID",
    name: "Player"
  });

  multiplayer.addEventListener("snapshot", event => {
    // event.detail.players contains the players currently in this room.
    console.log(event.detail.players);
  });

  multiplayer.connect();

  // Call when the local game character moves:
  // multiplayer.updateState({ x: 1, y: 0, z: 2, rotation: 90 });

  // Call when the player leaves the game:
  // multiplayer.disconnect();
</script>
```

The helper reconnects automatically, sends presence pings, and reconnects before the Vercel Function's maximum connection duration.

### WebSocket protocol

After connecting, the client receives:

```json
{
  "type": "server:ready",
  "roomId": "EXPERIENCE_ID",
  "playerId": "temporary-server-id",
  "playerName": "Player",
  "maxPlayers": 50,
  "reconnectAfterSeconds": 240
}
```

Send player state updates:

```json
{
  "type": "player:update",
  "state": {
    "x": 1,
    "y": 0,
    "z": 2,
    "rotation": 90,
    "animation": "walk"
  }
}
```

The server broadcasts `room:snapshot` messages containing the current players and their states. Send `{"type":"player:ping"}` periodically to refresh presence if the player is idle.

### Important implementation notes

- The current endpoint creates temporary guest sessions. PINKORI account authentication and verified display names must be connected before treating player IDs as trusted account identities.
- This server synchronizes room membership and player state. The actual game simulation and rendering still run in each game's client.
- Vercel closes WebSocket connections at the Function duration limit, so clients must reconnect and restore their room state.
- Redis credentials are server-side only.

## Add a game

Add an article inside the `<section id="games">` element in `index.html`:

```html
<article class="pinkori-game"
  data-id="game-example"
  data-featured="true"
  data-chart="true"
  data-rating="75"
  data-active="1.2K"
  data-visits="52.4K"
  data-maturity="All Ages"
  data-server-size="12"
  data-genre="Adventure"
  data-created="Nov 2026"
  data-updated="Nov 2026"
  data-voice-chat="Supported"
  data-camera="Not Supported"
  data-servers="Available"
  data-play-url="https://example.com/play">
  <img class="pinkori-image" src="https://example.com/cover.jpg" alt="">
  <h2 class="pinkori-title">Game title</h2>
  <div class="pinkori-developer">Developer name</div>
  <p class="pinkori-description">Full game description.</p>
</article>
```

Use a unique `data-id` for every game. Set `data-featured="true"` to show a game in Recommended For You and `data-chart="true"` to show it in Top Charts.
