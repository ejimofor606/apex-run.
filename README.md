# F1 Apex Run

Multiplayer F1 racing for friends, played in the phone browser. One friend hosts and shares a link or code, up to 8 drivers race 3 laps (the host can change this), and a results board shows everyone's time and gap to the winner.

## Run it on your computer

```
npm install
npm start
```

Open http://localhost:3000. Click "Host a race", then share the link. Friends on the same Wi-Fi can open `http://YOUR-COMPUTER-IP:3000`.

## Put it online for friends anywhere

Any host that runs Node works (Render, Fly.io, Railway). On Render: create a Web Service from this folder, build command `npm install`, start command `npm start`. Share the address it gives you.

## Controls

- Touch: press and hold anywhere to push, drag left or right to steer.
- Keyboard: arrow keys or WASD, hold Up or Space to push.
- Hold longer, go faster. Sit behind another car for a slipstream boost. Taking corners flat out pushes you wide.

## Files

- `server.js`: rooms, codes, bots, race timing, results
- `public/shared.js`: track and car physics (used by browser and server)
- `public/car.js`, `public/world.js`: 3D car and circuit
- `public/main.js`: game, controls, HUD, results screen
