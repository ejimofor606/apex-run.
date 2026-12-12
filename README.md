# F1 Apex Run

Multiplayer F1 racing for friends, played in the phone browser. One friend hosts and shares a link or code, up to 8 drivers race 3 laps (the host can change this), and a results board shows everyone's time and gap to the winner.

## Run it on your computer

```
npm install
npm start
```

Open http://localhost:3000. Click "Host a race", then share the link. Friends on the same Wi-Fi can open `http://YOUR-COMPUTER-IP:3000`.

## Put it online for friends anywhere

### Cloudflare (Workers + Durable Objects)

Each race room runs as one Durable Object, and the web files come from `public/`.

```
npm install
npx wrangler login
npx wrangler deploy
```

Wrangler prints your address, like `https://f1-apex-run.YOURNAME.workers.dev`. Open it, tap Host a race, and share the link. To try it locally first: `npx wrangler dev` (http://localhost:8787).

You can also deploy from GitHub: in the Cloudflare dashboard go to Workers & Pages, Create, Import a repository, and pick this repo. Leave the build command empty and use `npx wrangler deploy` as the deploy command.

### Any Node host (Render, Railway, Fly.io)

Create a Web Service from this repo with build command `npm install` and start command `npm start`.

## Controls

- Touch: press and hold anywhere to push, drag left or right to steer.
- Keyboard: arrow keys or WASD, hold Up or Space to push.
- Hold longer, go faster. Sit behind another car for a slipstream boost. Taking corners flat out pushes you wide.

## Files

- `game-core.js`: rooms, codes, bots, race timing, results (shared by both hosts)
- `server.js`: Node host (static files + WebSocket)
- `worker.js`, `wrangler.jsonc`: Cloudflare host
- `public/shared.js`: track and car physics (used by browser and server)
- `public/car.js`, `public/world.js`: 3D car and circuit
- `public/main.js`: game, controls, HUD, results screen
