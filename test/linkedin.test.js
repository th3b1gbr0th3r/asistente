import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AgentRegistry } from '../src/agents/index.js';
import { createLinkedInAgent } from '../src/agents/linkedin.js';
import { PersonalAssistantCore } from '../src/core.js';
import { buildArchitectureSvg, renderArchitecturePng } from '../src/diagram-renderer.js';
import {
  getLinkedInStatus,
  publishLinkedInPost,
  saveLinkedInToken,
} from '../src/linkedin-client.js';
import { ApprovalStore, redactSecrets } from '../src/security.js';

test('renderArchitecturePng generates a valid 1200x675 PNG diagram with 0600 perms', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asistente-diag-'));
  const pngPath = path.join(tmpDir, 'arch.png');
  try {
    const svg = buildArchitectureSvg({
      title: 'Arquitectura Multi-Agente IA',
      subtitle: 'Orquestación segura con aislamiento',
      layers: [
        { name: 'Canales', color: 'blue', nodes: [{ title: 'WhatsApp', detail: 'Texto y voz' }, { title: 'CLI', detail: 'Socket 0600' }] },
        { name: 'Agentes', color: 'indigo', nodes: [{ title: 'Orquestador', detail: 'Planificación' }, { title: 'Especialistas', detail: 'Herramientas' }] },
        { name: 'Seguridad', color: 'emerald', nodes: [{ title: 'Aprobaciones', detail: 'Código 4 hex' }] },
      ],
    });
    assert.match(svg, /<svg /);
    assert.match(svg, /Arquitectura Multi-Agente IA/);

    const rendered = await renderArchitecturePng(
      {
        title: 'Arquitectura Multi-Agente IA',
        layers: [
          { name: 'Entrada', nodes: [{ title: 'API Gateway', detail: 'OAuth2' }] },
          { name: 'Proceso', nodes: [{ title: 'Agentes IA', detail: 'Aislados' }] },
        ],
      },
      pngPath
    );
    assert.equal(rendered.ok, true);
    assert.ok(rendered.bytes > 1000, 'Rendered PNG should be non-trivial');
    assert.equal(fs.statSync(pngPath).mode & 0o777, 0o600);
    // PNG magic bytes: 89 50 4E 47
    const header = fs.readFileSync(pngPath).subarray(0, 4);
    assert.deepEqual(Array.from(header), [0x89, 0x50, 0x4e, 0x47]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('publishLinkedInPost uploads PNG image, publishes via REST Posts API, and redacts token', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asistente-li-'));
  const tokenPath = path.join(tmpDir, 'linkedin_token.json');
  const pngPath = path.join(tmpDir, 'diagram.png');
  fs.writeFileSync(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

  const fakeAccessToken = 'AQV_FakeLinkedInOAuthToken_987654321';
  saveLinkedInToken(
    {
      accessToken: fakeAccessToken,
      expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
      personUrn: 'urn:li:person:abc123',
      name: 'Ingeniero Demo',
    },
    tokenPath
  );

  try {
    assert.equal(fs.statSync(tokenPath).mode & 0o777, 0o600);
    assert.equal(redactSecrets(`Bearer ${fakeAccessToken}`), 'Bearer [REDACTED]');

    const st = getLinkedInStatus(tokenPath);
    assert.equal(st.authenticated, true);
    assert.equal(st.name, 'Ingeniero Demo');
    assert.ok(st.expiresInDays >= 29);

    const calls = [];
    const mockFetch = async (url, opts) => {
      calls.push({ url: String(url), method: opts?.method || 'GET', headers: opts?.headers || {} });
      if (String(url).includes('/rest/images?action=initializeUpload')) {
        return {
          ok: true,
          status: 200,
          async text() {
            return JSON.stringify({
              value: {
                uploadUrl: 'https://api.linkedin.com/mediaUpload/fake-slot',
                image: 'urn:li:image:D4D22AQFakeImg',
              },
            });
          },
        };
      }
      if (String(url).includes('/mediaUpload/fake-slot')) {
        return { ok: true, status: 201, async text() { return ''; } };
      }
      if (String(url).includes('/rest/posts')) {
        const body = JSON.parse(opts.body);
        assert.equal(body.author, 'urn:li:person:abc123');
        assert.equal(body.content.media.id, 'urn:li:image:D4D22AQFakeImg');
        assert.equal(opts.headers['X-Restli-Protocol-Version'], '2.0.0');
        assert.match(opts.headers['Linkedin-Version'], /^\d{6}$/);
        return {
          ok: true,
          status: 201,
          headers: new Map([['x-restli-id', 'urn:li:share:70000000001']]),
          async text() { return ''; },
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const res = await publishLinkedInPost(
      {
        text: 'Post técnico sobre arquitecturas multi-agente en producción.',
        imagePath: pngPath,
        altText: 'Diagrama de arquitectura',
        visibility: 'PUBLIC',
        tokenPath,
      },
      mockFetch
    );

    assert.equal(res.ok, true);
    assert.equal(res.hasImage, true);
    assert.equal(res.postUrn, 'urn:li:share:70000000001');
    assert.equal(res.postUrl, 'https://www.linkedin.com/feed/update/urn:li:share:70000000001/');
    assert.equal(calls.length, 3);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('@linkedin creates draft + PNG preview and requires written text approval to publish', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asistente-li-agent-'));
  const draftsDir = path.join(tmpDir, 'drafts');
  const tokenPath = path.join(tmpDir, 'linkedin_token.json');
  const publishedCalls = [];
  const imagePreviews = [];

  const linkedin = createLinkedInAgent({
    draftsDir,
    tokenPath,
    statusFn: () => ({ clientConfigured: true, authenticated: true, expired: false, expiresInDays: 55, name: 'Demo' }),
    publishPost: async (opts) => {
      publishedCalls.push(opts);
      return { ok: true, hasImage: Boolean(opts.imagePath), postUrn: 'urn:li:share:999', postUrl: 'https://www.linkedin.com/feed/update/urn:li:share:999/' };
    },
  });

  const registry = new AgentRegistry([linkedin]);
  const approvalStore = new ApprovalStore(60);
  const fakeAgent = {
    history: [],
    appendToHistory(role, text) {
      this.history.push({ role, parts: [{ text }] });
    },
    clearHistory() {
      this.history = [];
    },
    async chat(msg) {
      return msg;
    },
  };

  const core = new PersonalAssistantCore({ approvalStore, registry, agent: fakeAgent });
  core.setWhatsAppStatus({ connected: true, user: '34600000000@s.whatsapp.net' });
  core.setImageNotifier(async (imgPath, caption) => {
    imagePreviews.push({ imgPath, caption });
  });

  try {
    // 1. Create draft with architecture diagram
    const draftRes = await linkedin.handleToolCall(
      {
        name: 'linkedin_create_draft',
        args: {
          title: 'Orquestación Multi-Agente',
          text: 'Cómo diseñamos una arquitectura multi-agente con aislamiento en producción.',
          diagram: {
            title: 'Orquestación Multi-Agente',
            layers: [
              { name: 'Canales', nodes: [{ title: 'API / Chat' }] },
              { name: 'Agentes', nodes: [{ title: 'Orquestador' }, { title: 'Workers' }] },
            ],
          },
        },
      },
      {
        approvalStore,
        notifyImage: (p, c) => core.notifyWhatsAppImage(p, c),
      }
    );

    assert.equal(draftRes.status, 'ok');
    assert.equal(draftRes.preview_sent_to_whatsapp, true);
    assert.equal(imagePreviews.length, 1);
    assert.ok(fs.existsSync(draftRes.image_path));

    // 2. Propose publish (does NOT publish yet)
    const propRes = await linkedin.handleToolCall(
      {
        name: 'linkedin_propose_publish',
        args: { draft_id: draftRes.draft_id, visibility: 'PUBLIC' },
      },
      { approvalStore }
    );
    assert.equal(propRes.status, 'pending_approval');
    assert.equal(publishedCalls.length, 0);

    // 3. Voice approval MUST be blocked
    const voiceTry = await core.handleText('sí', { source: 'whatsapp', fromVoice: true });
    assert.match(voiceTry.reply, /Por seguridad/);
    assert.equal(publishedCalls.length, 0);

    // 4. Written approval publishes cleanly
    const approveRes = await core.handleText(`aprobar ${propRes.approval_id}`, { source: 'cli' });
    assert.equal(publishedCalls.length, 1);
    assert.equal(publishedCalls[0].imagePath, draftRes.image_path);
    assert.match(approveRes.reply, /Post publicado en LinkedIn/);
    assert.match(approveRes.reply, /urn:li:share:999/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
