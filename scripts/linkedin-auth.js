#!/usr/bin/env node
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';
import { config } from '../src/config.js';
import {
  buildLinkedInAuthUrl,
  exchangeLinkedInCode,
  fetchLinkedInUserInfo,
  saveLinkedInToken,
} from '../src/linkedin-client.js';
import { redactSecrets, writeAuditLog } from '../src/security.js';

const clientId = process.env.LINKEDIN_CLIENT_ID || config.linkedinClientId;
const clientSecret = process.env.LINKEDIN_CLIENT_SECRET || config.linkedinClientSecret;
const redirectUri = config.linkedinRedirectUri;

if (!clientId || !clientSecret) {
  console.error(
    '❌ Faltan LINKEDIN_CLIENT_ID o LINKEDIN_CLIENT_SECRET en tu entorno (o en .env).'
  );
  console.error(
    '   Expórtalas en tu terminal (ej. source ~/.bashrc) o añádelas a .env y vuelve a ejecutar `npm run linkedin:auth`.'
  );
  process.exit(1);
}

const parsedRedirect = new URL(redirectUri);
const host = parsedRedirect.hostname || '127.0.0.1';
const port = Number(parsedRedirect.port || 8765);
const callbackPath = parsedRedirect.pathname || '/callback';
const expectedState = crypto.randomBytes(16).toString('hex');
const authUrl = buildLinkedInAuthUrl({ clientId, redirectUri, state: expectedState });

function tryOpenBrowser(url) {
  try {
    const child = spawn('xdg-open', [url], {
      detached: true,
      stdio: 'ignore',
    });
    child.on('error', () => {});
    child.unref();
  } catch {
    // User can open URL manually
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const reqUrl = new URL(req.url || '/', `http://${host}:${port}`);
    if (reqUrl.pathname !== callbackPath) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }

    const error = reqUrl.searchParams.get('error');
    const errorDesc = reqUrl.searchParams.get('error_description');
    if (error) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<h2>Autorización cancelada</h2><p>${redactSecrets(errorDesc || error)}</p>`);
      console.error(`❌ Autorización rechazada por LinkedIn: ${redactSecrets(errorDesc || error)}`);
      server.close(() => process.exit(1));
      return;
    }

    const state = reqUrl.searchParams.get('state');
    const code = reqUrl.searchParams.get('code');
    if (!code || state !== expectedState) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h2>Error de validación (state inválido)</h2>');
      console.error('❌ State OAuth inválido o código ausente.');
      server.close(() => process.exit(1));
      return;
    }

    const tokenRes = await exchangeLinkedInCode({ code, clientId, clientSecret, redirectUri });
    const userInfo = await fetchLinkedInUserInfo(tokenRes.accessToken);
    const expiresAt = Date.now() + tokenRes.expiresIn * 1000;

    saveLinkedInToken({
      accessToken: tokenRes.accessToken,
      expiresAt,
      expiresIn: tokenRes.expiresIn,
      scope: tokenRes.scope,
      personUrn: userInfo.personUrn,
      name: userInfo.name,
      email: userInfo.email,
      updatedAt: new Date().toISOString(),
    });

    writeAuditLog('linkedin_oauth_authorized', {
      hasPersonUrn: Boolean(userInfo.personUrn),
      expiresInDays: Math.ceil(tokenRes.expiresIn / (24 * 60 * 60)),
    });

    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(
      '<h2>✅ LinkedIn conectado correctamente</h2><p>Ya puedes cerrar esta pestaña y volver a la terminal o a WhatsApp.</p>'
    );

    const days = Math.ceil(tokenRes.expiresIn / (24 * 60 * 60));
    console.log(`\n✅ LinkedIn autorizado correctamente para: ${userInfo.name}`);
    console.log(`🔒 Token guardado en data/linkedin_token.json (permisos 0600, válido ~${days} días).`);
    console.log('ℹ️  Ya puedes usar @linkedin desde WhatsApp o CLI (recuerda reiniciar asistente.service si lo acabas de instalar).\n');
    server.close(() => process.exit(0));
  } catch (err) {
    const msg = redactSecrets(err?.message || String(err));
    res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<h2>❌ Error completando OAuth</h2><p>${msg}</p>`);
    console.error(`❌ Error completando OAuth de LinkedIn: ${msg}`);
    server.close(() => process.exit(1));
  }
});

server.listen(port, host, () => {
  console.log('\n🔐 Autorización OAuth2 de LinkedIn');
  console.log(`   Escuchando callback local en ${redirectUri}\n`);
  console.log('👉 Abre este enlace en el navegador donde tienes LinkedIn iniciado:\n');
  console.log(`   ${authUrl}\n`);
  console.log('Esperando confirmación en el navegador (Ctrl+C para cancelar)...');
  tryOpenBrowser(authUrl);
});
