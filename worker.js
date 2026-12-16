// F1 Apex Run on Cloudflare: static files come from ./public, each race room is one Durable Object.
import { DurableObject } from 'cloudflare:workers';
import { handleMessage, handleClose } from './public/game-core.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => {
  const b = crypto.getRandomValues(new Uint8Array(3));
  return 'APEX-' + [...b].map((x) => ALPHABET[x % ALPHABET.length]).join('');
};
const normCode = (c) => { c = String(c || '').toUpperCase().replace(/\s/g, ''); return c.startsWith('APEX-') ? c : 'APEX-' + c; };

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.rooms = new Map();
  }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    const url = new URL(request.url);
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();
    const conn = {
      readyState: 1,
      send: (s) => { try { server.send(s); } catch { /* socket already closed */ } },
      playerId: null, roomCode: null,
      codeHint: url.searchParams.get('code'),
      fixedStep: true, // Cloudflare's clock only moves on I/O, so bots step a fixed amount per tick
    };
    server.addEventListener('message', (e) => { if (typeof e.data === 'string') handleMessage(conn, e.data, this.rooms); });
    const gone = () => { if (conn.readyState === 3) return; conn.readyState = 3; handleClose(conn, this.rooms); };
    server.addEventListener('close', gone);
    server.addEventListener('error', gone);
    return new Response(null, { status: 101, webSocket: client });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/health') return new Response('ok');
    if (url.pathname === '/ws') {
      const wantNew = url.searchParams.get('new');
      const code = wantNew ? newCode() : normCode(url.searchParams.get('room'));
      if (!/^APEX-[A-Z0-9]{3}$/.test(code)) return new Response('Bad room code', { status: 400 });
      const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
      const target = new URL(request.url);
      target.searchParams.set('code', code);
      return stub.fetch(new Request(target, request));
    }
    return new Response('Not found', { status: 404 });
  },
};
