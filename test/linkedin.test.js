import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AgentRegistry } from '../src/agents/index.js';
import { createLinkedInAgent } from '../src/agents/linkedin.js';
import { createMarketingAgent } from '../src/agents/marketing.js';
import { PersonalAssistantCore } from '../src/core.js';
import { buildArchitectureSvg, renderArchitecturePng } from '../src/diagram-renderer.js';
import {
  escapeLinkedInCommentary,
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

test('publishLinkedInPost supports multiImage posts, detects image MIME, and enforces 3000-char limit', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asistente-li-multi-'));
  const tokenPath = path.join(tmpDir, 'linkedin_token.json');
  const pngPath = path.join(tmpDir, 'one.png');
  const jpgPath = path.join(tmpDir, 'two.jpg');
  fs.writeFileSync(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  fs.writeFileSync(jpgPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0]));

  saveLinkedInToken(
    {
      accessToken: 'AQV_MultiTestToken_123456',
      expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
      personUrn: 'urn:li:person:multi123',
      name: 'Demo Multi',
    },
    tokenPath
  );

  try {
    // Reject >3000 chars before hitting API
    await assert.rejects(
      () =>
        publishLinkedInPost(
          { text: 'a'.repeat(3001), tokenPath },
          async () => {
            throw new Error('Should not call fetch when commentary exceeds 3000 chars');
          }
        ),
      /supera el límite de LinkedIn/
    );

    let uploadIndex = 0;
    const putContentTypes = [];
    let capturedBody = null;
    const mockFetch = async (url, opts) => {
      if (String(url).includes('/rest/images?action=initializeUpload')) {
        uploadIndex += 1;
        return {
          ok: true,
          status: 200,
          async text() {
            return JSON.stringify({
              value: {
                uploadUrl: `https://api.linkedin.com/mediaUpload/slot-${uploadIndex}`,
                image: `urn:li:image:img${uploadIndex}`,
              },
            });
          },
        };
      }
      if (String(url).includes('/mediaUpload/slot-')) {
        putContentTypes.push(opts.headers['Content-Type']);
        return { ok: true, status: 201, async text() { return ''; } };
      }
      if (String(url).includes('/rest/posts')) {
        capturedBody = JSON.parse(opts.body);
        return {
          ok: true,
          status: 201,
          headers: new Map([['x-restli-id', 'urn:li:share:70000000002']]),
          async text() { return ''; },
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const res = await publishLinkedInPost(
      {
        text: 'Post multi-imagen con dos piezas visuales.',
        images: [
          { path: pngPath, altText: 'Primera imagen PNG' },
          { path: jpgPath, altText: 'Segunda imagen JPG' },
        ],
        tokenPath,
      },
      mockFetch
    );

    assert.equal(res.ok, true);
    assert.equal(res.hasImage, true);
    assert.equal(res.imageCount, 2);
    assert.deepEqual(putContentTypes, ['image/png', 'image/jpeg']);
    assert.deepEqual(capturedBody.content, {
      multiImage: {
        images: [
          { id: 'urn:li:image:img1', altText: 'Primera imagen PNG' },
          { id: 'urn:li:image:img2', altText: 'Segunda imagen JPG' },
        ],
      },
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('@linkedin attaches multiple local images, copies them into draftsDir with 0600 perms, and blocks forbidden paths', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asistente-li-attach-'));
  const draftsDir = path.join(tmpDir, 'drafts');
  const assetsDir = path.join(tmpDir, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  const img1 = path.join(assetsDir, 'flujo.png');
  const img2 = path.join(assetsDir, 'caso.png');
  fs.writeFileSync(img1, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));
  fs.writeFileSync(img2, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));

  const publishedCalls = [];
  const imagePreviews = [];
  const linkedin = createLinkedInAgent({
    draftsDir,
    tokenPath: path.join(tmpDir, 'token.json'),
    statusFn: () => ({ clientConfigured: true, authenticated: true, expired: false, expiresInDays: 50, name: 'Demo' }),
    publishPost: async (opts) => {
      publishedCalls.push(opts);
      return {
        ok: true,
        hasImage: true,
        imageCount: opts.images?.length || 0,
        postUrn: 'urn:li:share:1234',
        postUrl: 'https://www.linkedin.com/feed/update/urn:li:share:1234/',
      };
    },
  });

  const approvalStore = new ApprovalStore(60);
  try {
    // Forbidden path blocked
    const forbiddenRes = await linkedin.handleToolCall({
      name: 'linkedin_create_draft',
      args: {
        title: 'Prohibido',
        text: 'Prueba',
        image_paths: ['/home/jgonzalezr/molins/secret.png'],
      },
    });
    assert.equal(forbiddenRes.status, 'error');
    assert.match(forbiddenRes.error, /prohibida/i);

    // >3000 chars blocked
    const longRes = await linkedin.handleToolCall({
      name: 'linkedin_create_draft',
      args: {
        title: 'Largo',
        text: 'x'.repeat(3005),
      },
    });
    assert.equal(longRes.status, 'error');
    assert.match(longRes.error, /límite de LinkedIn/i);

    // Valid multi-image draft
    const draftRes = await linkedin.handleToolCall(
      {
        name: 'linkedin_create_draft',
        args: {
          title: 'Caso th3b1gbr0th3r IT + DBM',
          text: 'Resumen del caso con dos imágenes oficiales.',
          image_paths: [img1, img2],
          image_alt_texts: ['Flujo de trabajo', 'Caso real DBM'],
        },
      },
      {
        approvalStore,
        notifyImage: async (p, c) => {
          imagePreviews.push({ p, c });
          return { ok: true };
        },
      }
    );

    assert.equal(draftRes.status, 'ok');
    assert.equal(draftRes.image_count, 2);
    assert.equal(draftRes.previews_sent_count, 2);
    assert.equal(imagePreviews.length, 2);
    for (const p of draftRes.image_paths) {
      assert.ok(p.startsWith(draftsDir));
      assert.equal(fs.statSync(p).mode & 0o777, 0o600);
    }

    const propRes = await linkedin.handleToolCall(
      { name: 'linkedin_propose_publish', args: { draft_id: draftRes.draft_id } },
      { approvalStore }
    );
    assert.equal(propRes.status, 'pending_approval');
    assert.equal(propRes.image_count, 2);

    const record = approvalStore.take(propRes.approval_id);
    const execRes = await linkedin.executeApprovedAction(record);
    assert.equal(execRes.ok, true);
    assert.equal(publishedCalls.length, 1);
    assert.equal(publishedCalls[0].images.length, 2);
    assert.match(execRes.message, /con 2 imágenes adjuntas/);

    // Published draft cannot be updated
    const publishedUpdate = await linkedin.handleToolCall({
      name: 'linkedin_update_draft',
      args: { draft_id: draftRes.draft_id, text: 'Intento de editar publicado' },
    });
    assert.equal(publishedUpdate.status, 'error');
    assert.match(publishedUpdate.error, /ya está publicado/i);

    // Unpublished draft can be inspected and updated
    const draft2 = await linkedin.handleToolCall({
      name: 'linkedin_create_draft',
      args: { title: 'Borrador editable', text: 'Texto inicial' },
    });
    const fetched = await linkedin.handleToolCall({
      name: 'linkedin_get_draft',
      args: { draft_id: draft2.draft_id },
    });
    assert.equal(fetched.status, 'ok');
    assert.equal(fetched.draft.text, 'Texto inicial');

    const updated = await linkedin.handleToolCall({
      name: 'linkedin_update_draft',
      args: {
        draft_id: draft2.draft_id,
        title: 'Borrador revisado por mkt',
        text: 'Texto revisado sin emojis.',
        image_paths: [img1],
        image_alt_texts: ['Flujo oficial'],
      },
    });
    assert.equal(updated.status, 'ok');
    assert.equal(updated.image_count, 1);
    const fetchedAfter = await linkedin.handleToolCall({
      name: 'linkedin_get_draft',
      args: { draft_id: draft2.draft_id },
    });
    assert.equal(fetchedAfter.draft.title, 'Borrador revisado por mkt');
    assert.equal(fetchedAfter.draft.text, 'Texto revisado sin emojis.');
    assert.equal(fetchedAfter.draft.image_count, 1);

    // Always provides a publication link even if API omits x-restli-id header
    const noUrlAgent = createLinkedInAgent({
      draftsDir,
      tokenPath: path.join(tmpDir, 'token.json'),
      statusFn: () => ({ clientConfigured: true, authenticated: true, expired: false, expiresInDays: 50, name: 'Demo' }),
      publishPost: async () => ({ ok: true, hasImage: false, imageCount: 0, postUrn: '', postUrl: null }),
    });
    const prop2 = await noUrlAgent.handleToolCall(
      { name: 'linkedin_propose_publish', args: { draft_id: draft2.draft_id } },
      { approvalStore }
    );
    const exec2 = await noUrlAgent.executeApprovedAction(approvalStore.take(prop2.approval_id));
    assert.equal(exec2.ok, true);
    assert.match(exec2.postUrl, /^https:\/\/www\.linkedin\.com\//);
    assert.match(exec2.message, /Enlace a la publicación: https:\/\/www\.linkedin\.com\//);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('publishLinkedInPost supports MP4 video upload (init, chunk PUT, finalize, poll, post)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asistente-li-vid-'));
  const tokenPath = path.join(tmpDir, 'linkedin_token.json');
  const vidPath = path.join(tmpDir, 'demo.mp4');
  fs.writeFileSync(vidPath, Buffer.alloc(1024, 0x42));

  saveLinkedInToken(
    {
      accessToken: 'AQV_VideoToken_123456',
      expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
      personUrn: 'urn:li:person:vid123',
      name: 'Demo Video',
    },
    tokenPath
  );

  try {
    let capturedPostBody = null;
    const steps = [];
    const mockFetch = async (url, opts) => {
      const u = String(url);
      if (u.includes('/rest/videos?action=initializeUpload')) {
        steps.push('init');
        return {
          ok: true,
          status: 200,
          async text() {
            return JSON.stringify({
              value: {
                video: 'urn:li:video:D4D10AQVidTest',
                uploadToken: 'tok-1',
                uploadInstructions: [
                  { firstByte: 0, lastByte: 1023, uploadUrl: 'https://api.linkedin.com/dms/part-1' },
                ],
              },
            });
          },
        };
      }
      if (u.includes('/dms/part-1')) {
        steps.push('put');
        return {
          ok: true,
          status: 200,
          headers: new Map([['etag', '"etag-part-1"']]),
          async text() { return ''; },
        };
      }
      if (u.includes('/rest/videos?action=finalizeUpload')) {
        steps.push('finalize');
        const finBody = JSON.parse(opts.body);
        assert.deepEqual(finBody.finalizeUploadRequest.uploadedPartIds, ['etag-part-1']);
        return { ok: true, status: 200, async text() { return ''; } };
      }
      if (u.includes('/rest/videos/urn%3Ali%3Avideo%3AD4D10AQVidTest')) {
        steps.push('poll');
        return { ok: true, status: 200, async text() { return JSON.stringify({ status: 'AVAILABLE' }); } };
      }
      if (u.includes('/rest/posts')) {
        steps.push('post');
        capturedPostBody = JSON.parse(opts.body);
        return {
          ok: true,
          status: 201,
          headers: new Map([['x-restli-id', 'urn:li:ugcPost:70000000099']]),
          async text() { return ''; },
        };
      }
      throw new Error(`Unexpected URL: ${u}`);
    };

    const res = await publishLinkedInPost(
      {
        text: 'Post con vídeo MP4 de automatización.',
        videoPath: vidPath,
        videoTitle: 'Automatización DevOps',
        tokenPath,
        videoPollIntervalMs: 0,
      },
      mockFetch
    );

    assert.equal(res.ok, true);
    assert.equal(res.hasVideo, true);
    assert.equal(res.postUrl, 'https://www.linkedin.com/feed/update/urn:li:ugcPost:70000000099/');
    assert.deepEqual(steps, ['init', 'put', 'finalize', 'poll', 'post']);
    assert.deepEqual(capturedPostBody.content, {
      media: {
        id: 'urn:li:video:D4D10AQVidTest',
        title: 'Automatización DevOps',
      },
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('@linkedin auto-archives numbered posts into @marketing repo knowledge base with INDEX.md', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asistente-mkt-'));
  const draftsDir = path.join(tmpDir, 'drafts');
  const postsDir = path.join(tmpDir, 'posts');
  const playbookPath = path.join(tmpDir, 'PLAYBOOK.md');
  fs.writeFileSync(playbookPath, '# Playbook Demo\nReglas de copy.\n', 'utf8');

  const linkedin = createLinkedInAgent({
    draftsDir,
    tokenPath: path.join(tmpDir, 'token.json'),
    marketingPostsDir: postsDir,
    statusFn: () => ({ clientConfigured: true, authenticated: true, expired: false, expiresInDays: 50, name: 'Demo' }),
    publishPost: async ({ text }) => ({
      ok: true,
      hasImage: false,
      hasVideo: false,
      imageCount: 0,
      postUrn: `urn:li:share:${text.length}`,
      postUrl: `https://www.linkedin.com/feed/update/urn:li:share:${text.length}/`,
    }),
  });

  const marketing = createMarketingAgent({ postsDir, playbookPath });
  const approvalStore = new ApprovalStore(60);

  try {
    // Publish post 1 -> POST-001
    const d1 = await linkedin.handleToolCall({
      name: 'linkedin_create_draft',
      args: { title: 'Primer caso real', text: 'Historia real de automatización número uno.' },
    });
    const p1 = await linkedin.handleToolCall(
      { name: 'linkedin_propose_publish', args: { draft_id: d1.draft_id } },
      { approvalStore }
    );
    const e1 = await linkedin.executeApprovedAction(approvalStore.take(p1.approval_id));
    assert.equal(e1.ok, true);
    assert.equal(e1.marketingPostId, 'POST-001');
    assert.match(e1.message, /Archivado por @marketing: `POST-001`/);

    // Publish post 2 -> POST-002
    const d2 = await linkedin.handleToolCall({
      name: 'linkedin_create_draft',
      args: { title: 'Segundo caso DevOps', text: 'Historia real número dos con más detalle técnico.' },
    });
    const p2 = await linkedin.handleToolCall(
      { name: 'linkedin_propose_publish', args: { draft_id: d2.draft_id } },
      { approvalStore }
    );
    const e2 = await linkedin.executeApprovedAction(approvalStore.take(p2.approval_id));
    assert.equal(e2.ok, true);
    assert.equal(e2.marketingPostId, 'POST-002');

    // Verify INDEX.md and @marketing tools
    const indexMd = fs.readFileSync(path.join(postsDir, 'INDEX.md'), 'utf8');
    assert.match(indexMd, /POST-001/);
    assert.match(indexMd, /POST-002/);

    const listRes = await marketing.handleToolCall({ name: 'marketing_list_posts', args: {} });
    assert.equal(listRes.status, 'ok');
    assert.equal(listRes.count, 2);
    assert.equal(listRes.next_post_id, 'POST-003');

    const updateRes = await marketing.handleToolCall({
      name: 'marketing_update_post_notes',
      args: {
        post_id: 'POST-002',
        learnings: '- El gancho en primera persona duplicó los comentarios.',
      },
    });
    assert.equal(updateRes.status, 'ok');

    const readRes = await marketing.handleToolCall({ name: 'marketing_read_post', args: { post_id: '2' } });
    assert.equal(readRes.status, 'ok');
    assert.match(readRes.content, /duplicó los comentarios/);

    const pbRes = await marketing.handleToolCall({ name: 'marketing_get_playbook', args: {} });
    assert.equal(pbRes.status, 'ok');
    assert.match(pbRes.content, /Playbook Demo/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('escapeLinkedInCommentary escapes Little Text reserved chars while preserving URLs and hashtags', () => {
  const raw =
    'Proyecto Aegis (Parte 1): [Zero-Trust] *importante* _test_ @user ~a~ | <tag> #DevSecOps #Kubernetes https://example.com/path_with_underscore/a.html';
  const escaped = escapeLinkedInCommentary(raw);
  assert.match(escaped, /\\\(Parte 1\\\)/);
  assert.match(escaped, /\\\[Zero-Trust\\\]/);
  assert.match(escaped, /\\\*importante\\\*/);
  assert.match(escaped, /\\_test\\_/);
  assert.match(escaped, /\\@user/);
  assert.match(escaped, /\\~a\\~/);
  assert.match(escaped, /\\\|/);
  assert.match(escaped, /\\<tag\\>/);
  assert.match(escaped, /#DevSecOps #Kubernetes/);
  assert.match(escaped, /https:\/\/example\.com\/path_with_underscore\/a\.html/);
});
