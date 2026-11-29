# PINKORI Games Catalog

This repository is the shared HTML catalog for the PINKORI Web Client and Mobile Client.

## How it works

- The catalog is the root `index.html` page.
- Each game is stored as an HTML `<article class="pinkori-game">` element.
- Both clients download this HTML page, read its game elements, and build their game cards and details from them.
- There is no games JSON file and no API endpoint. `vercel.json` only adds the cross-origin response headers needed by the two clients.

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

Use a unique `data-id` for every game. Set `data-featured="true"` to show a game in Recommended For You and `data-chart="true"` to show it in Top Charts. A game can appear in both sections. The number of cards is determined by the number of matching HTML entries.
