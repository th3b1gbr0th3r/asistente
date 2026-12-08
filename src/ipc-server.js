import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { config } from './config.js';
import { redactSecrets, writeAuditLog } from './security.js';

const MAX_BODY_BYTES = 256 * 1024;

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * Starts a local-only Unix domain socket HTTP server (chmod 600) so CLI tools and agy CLI
 * can talk to the exact same live assistant core (shared history, agents, and approvals).
 */
export async function startIpcServer(core, socketPath = config.socketPath) {
  fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 });

  // Clean up any stale socket left by an ungraceful shutdown
  if (fs.existsSync(socketPath)) {
    try {
      fs.unlinkSync(socketPath);
    } catch {
      // ignore
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');

      if (req.method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, core.getStatus());
        return;
      }

      if (req.method === 'GET' && url.pathname === '/agents') {
        sendJson(res, 200, { ok: true, agents: core.registry.list() });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/pending') {
        sendJson(res, 200, { ok: true, pending: core.approvalStore.list() });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/tasks') {
        sendJson(res, 200, { ok: true, activeTasks: core.listActiveTasks() });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/notify') {
        const body = await readJsonBody(req);
        const text = String(body?.text || '').trim();
        if (!text) {
          sendJson(res, 400, { ok: false, error: 'El campo "text" es obligatorio.' });
          return;
        }
        const resNotify = await core.notifyWhatsApp(text);
        sendJson(res, resNotify.ok ? 200 : 503, resNotify);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/notify-image') {
        const body = await readJsonBody(req);
        const imagePath = String(body?.imagePath || '').trim();
        const caption = String(body?.caption || '').trim();
        if (!imagePath) {
          sendJson(res, 400, { ok: false, error: 'El campo "imagePath" es obligatorio.' });
          return;
        }
        const resolved = path.resolve(imagePath);
        if (!resolved.startsWith(`${config.dataDir}${path.sep}`)) {
          sendJson(res, 403, { ok: false, error: 'Solo se permiten imágenes dentro de data/.' });
          return;
        }
        if (!fs.existsSync(resolved)) {
          sendJson(res, 404, { ok: false, error: 'Imagen no encontrada.' });
          return;
        }
        const resNotify = await core.notifyWhatsAppImage(resolved, caption);
        sendJson(res, resNotify.ok ? 200 : 503, resNotify);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/message') {
        const body = await readJsonBody(req);
        const text = String(body?.text || '').trim();
        if (!text) {
          sendJson(res, 400, { ok: false, error: 'El campo "text" es obligatorio.' });
          return;
        }
        const source = body?.source === 'agy' ? 'agy' : 'cli';
        const agentId = body?.agentId ? String(body.agentId).trim() : null;

        writeAuditLog('ipc_message', { source, agentId: agentId || undefined, length: text.length });
        const result = await core.enqueue(() =>
          core.handleText(text, { source, agentId })
        );
        sendJson(res, 200, {
          ok: !result.error,
          reply: result.reply,
          messages: result.messages,
          pendingCount: core.approvalStore.list().length,
        });
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      const message = redactSecrets(err?.message || String(err));
      sendJson(res, 500, { ok: false, error: message });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => {
      server.removeListener('error', reject);
      try {
        fs.chmodSync(socketPath, 0o600);
      } catch {
        // ignore
      }
      resolve();
    });
  });

  const close = () =>
    new Promise((resolve) => {
      server.close(() => {
        try {
          if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);
        } catch {
          // ignore
        }
        resolve();
      });
    });

  return { server, socketPath, close };
}
