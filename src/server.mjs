import http from 'node:http';
import path from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// Serves the src/ folder read-only on the loopback interface. Any file below src/
// with a known type is served, so new components and chip targets need no allowlist edit.
const root = path.dirname(fileURLToPath(import.meta.url));
const mime = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.pdf': 'application/pdf',
  '.c': 'text/plain; charset=utf-8', '.h': 'text/plain; charset=utf-8', '.ld': 'text/plain; charset=utf-8'
};
const server = http.createServer(async (request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
  if (request.method === 'GET' && pathname === '/favicon.ico') { response.writeHead(204); response.end(); return; }
  const file = path.resolve(root, '.' + (pathname === '/' ? '/openbox.html' : pathname));
  const type = mime[path.extname(file).toLowerCase()];
  // Refuse anything outside src/, hidden files, the server itself and unknown types.
  const inside = file.startsWith(root + path.sep);
  const hidden = path.relative(root, file).split(path.sep).some(part => part.startsWith('.'));
  if (request.method !== 'GET' || !inside || hidden || !type || file === fileURLToPath(import.meta.url)) {
    response.writeHead(404); response.end('Not found.'); return;
  }
  try {
    if (!(await stat(file)).isFile()) throw new Error('not a file');
    const content = await readFile(file);
    response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    response.end(content);
  } catch {
    response.writeHead(404); response.end('Not found.');
  }
});
server.on('error', error => { console.error(error.message); process.exitCode = 1; });
server.listen(Number(process.env.CHIP_OPENBOX_PORT || 8765), '127.0.0.1', () => {
  console.log('Chip Openbox: http://127.0.0.1:' + server.address().port);
});
