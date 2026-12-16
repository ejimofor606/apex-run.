// F1 Apex Run server for Node hosts (Render, Railway, your own computer): static files plus WebSocket rooms.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { handleMessage, handleClose } from './public/game-core.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

function serveFile(res, file) {
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  let p = decodeURIComponent(url.pathname);
  if (p === '/health') { res.writeHead(200); res.end('ok'); return; }
  if (p.startsWith('/vendor/')) {
    const f = path.normalize(path.join(__dirname, 'node_modules/three/build', p.slice(8)));
    if (!f.startsWith(path.join(__dirname, 'node_modules/three/build'))) { res.writeHead(403); res.end(); return; }
    return serveFile(res, f);
  }
  if (p === '/') p = '/index.html';
  const f = path.normalize(path.join(__dirname, 'public', p));
  if (!f.startsWith(path.join(__dirname, 'public'))) { res.writeHead(403); res.end(); return; }
  serveFile(res, f);
});

const rooms = new Map();
const wss = new WebSocketServer({ server });
wss.on('connection', (ws) => {
  ws.on('message', (raw) => handleMessage(ws, String(raw), rooms));
  ws.on('close', () => handleClose(ws, rooms));
});

server.listen(PORT, () => console.log(`F1 Apex Run on http://localhost:${PORT}`));
