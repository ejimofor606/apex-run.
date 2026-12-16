// Offline stand-in for the game server: runs the same game core (rooms, bots, oil, results) inside the page,
// so the game can be played from a single file with no server (solo against bots).
import { handleMessage, handleClose } from './game-core.js';

export class LocalWS {
  constructor() {
    this.readyState = 0;
    this.rooms = new Map();
    this.conn = {
      readyState: 1, playerId: null, roomCode: null, fixedStep: false,
      send: (s) => setTimeout(() => this.onmessage && this.onmessage({ data: s }), 0),
    };
    setTimeout(() => { this.readyState = 1; this.onopen && this.onopen(); }, 30);
  }
  send(raw) {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.type === 'join') { this.conn.send(JSON.stringify({ type: 'error', msg: 'Joining friends needs the online version. Here you race solo against bots.' })); return; }
    handleMessage(this.conn, raw, this.rooms);
  }
  close() { handleClose(this.conn, this.rooms); this.readyState = 3; }
}
