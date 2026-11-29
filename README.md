# PINKORI Game Catalog

This repository powers the shared game catalog used by the PINKORI Web Client and Mobile Client.

## Vercel setup

1. Import this repository into Vercel and deploy it to the `pinkori-game.vercel.app` domain.
2. In Vercel Project Settings → Environment Variables, add:
   - `GITHUB_TOKEN`: a GitHub fine-grained personal access token with **Contents: Read and write** permission for `yggghg379-netizen/game`.
   - `ADMIN_KEY`: a long private password used by the catalog editor.
3. Redeploy after adding the variables.

The token stays on the server and is never sent to the browser. The public API reads the catalog; only requests with the admin key can write it.

## Editor

Open the root domain to manage games. Add, edit, or delete games. Each record can be shown in Recommended For You, Top Charts, or both.

The API endpoint is `/api/games`. It returns `{ "games": [...] }`.

## Game fields

Each record contains `id`, `title`, `developer`, `image`, `description`, `rating`, `active`, `visits`, `maturity`, `genre`, `serverSize`, `created`, `updated`, `voiceChat`, `camera`, `servers`, `playUrl`, `featured`, and `chart`.
