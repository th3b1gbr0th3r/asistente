import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AgentRegistry, createDefaultRegistry } from '../src/agents/index.js';
import { PersonalAssistantCore, parseAgentMention } from '../src/core.js';
import { startIpcServer } from '../src/ipc-server.js';
import { LongTermMemory, loadSoulPrompt } from '../src/memory.js';
import { ApprovalStore } from '../src/security.js';
import { formatForWhatsApp, shouldBypassDebounce } from '../src/whatsapp-format.js';

function unixRequest(socketPath, method, pathName, body = null) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const req = http.request(
      {
        socketPath,
        method,
        path: pathName,
        headers:
          payload !== null
            ? {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload),
              }
            : {},
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode,
            data: JSON.parse(Buffer.concat(chunks).toString('utf8')),
          });
        });
      }
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function createFakeAgent() {
  return {
    history: [],
    calls: [],
    clearHistory() {
      this.history = [];
    },
    recordCommandExecution(entry) {
      this.history.push({ role: 'user', parts: [{ text: entry.command }] });
    },
    async chat(message, opts) {
      this.calls.push({ message, opts });
      this.history.push({ role: 'user', parts: [{ text: message }] });
      return `echo(${opts.source}${opts.agentId ? `:${opts.agentId}` : ''}): ${message}`;
    },
  };
}

test('AgentRegistry registers default sysadmin agent and prevents duplicate tool names', () => {
  const registry = createDefaultRegistry();
  const agents = registry.list();
  assert.equal(agents.length, 1);
  assert.equal(agents[0].id, 'sysadmin');
  assert.ok(agents[0].tools.includes('lock_screen'));
  assert.ok(agents[0].tools.includes('run_readonly_command'));
  assert.ok(agents[0].tools.includes('propose_admin_command'));

  const custom = new AgentRegistry();
  custom.register({
    id: 'demo',
    name: 'Demo',
    description: 'Test agent',
    getSystemInstruction: () => 'demo',
    functionDeclarations: [{ name: 'ping_demo' }],
    handleToolCall: async () => ({ ok: true }),
  });

  assert.throws(() => {
    custom.register({
      id: 'demo2',
      name: 'Demo 2',
      description: 'Conflict',
      getSystemInstruction: () => 'demo2',
      functionDeclarations: [{ name: 'ping_demo' }],
      handleToolCall: async () => ({ ok: true }),
    });
  }, /Duplicate tool declaration/);
});

test('parseAgentMention resolves known and unknown @agent prefixes', () => {
  const registry = createDefaultRegistry();
  assert.deepEqual(parseAgentMention('@sysadmin revisa disco', registry), {
    agentId: 'sysadmin',
    message: 'revisa disco',
  });
  assert.deepEqual(parseAgentMention('@desconocido hola', registry), {
    agentId: null,
    unknownAgent: 'desconocido',
    message: 'hola',
  });
  assert.deepEqual(parseAgentMention('hola normal', registry), {
    agentId: null,
    message: 'hola normal',
  });
});

test('PersonalAssistantCore handles commands, voice approval guard, and @agent routing', async () => {
  const approvalStore = new ApprovalStore(60);
  const fakeAgent = createFakeAgent();
  const executed = [];
  const core = new PersonalAssistantCore({
    approvalStore,
    agent: fakeAgent,
    executor: async (rec) => {
      executed.push(rec);
      return { ok: true, exitCode: 0, timedOut: false, stdout: 'done', stderr: '' };
    },
  });

  const agentsRes = await core.handleText('/agentes', { source: 'cli' });
  assert.match(agentsRes.reply, /@sysadmin/);

  const targeted = await core.handleText('@sysadmin revisa uptime', { source: 'agy' });
  assert.equal(targeted.reply, 'echo(agy:sysadmin): revisa uptime');

  // Propose an admin command and verify voice approval is blocked while text approval works
  const pending = approvalStore.create({
    command: 'systemctl restart nginx',
    useSudo: true,
    reason: 'Reiniciar nginx',
    riskLevel: 'medium',
  });

  const voiceApprove = await core.handleText('Sí.', {
    source: 'whatsapp',
    fromVoice: true,
  });
  assert.match(voiceApprove.reply, /Por seguridad/);
  assert.equal(executed.length, 0);
  assert.equal(approvalStore.list().length, 1);

  const textApprove = await core.handleText(`aprobar ${pending.id}`, { source: 'cli' });
  assert.equal(executed.length, 1);
  assert.equal(executed[0].id, pending.id);
  assert.match(textApprove.reply, /Resultado/);
});

test('IPC Unix socket exposes /health, /agents, and /message with 0600 permissions', async () => {
  const socketPath = path.join(os.tmpdir(), `asistente-test-${process.pid}-${Date.now()}.sock`);
  const fakeAgent = createFakeAgent();
  const core = new PersonalAssistantCore({
    approvalStore: new ApprovalStore(60),
    agent: fakeAgent,
  });
  core.setWhatsAppStatus({ connected: true, user: '34600000000@s.whatsapp.net' });

  const ipc = await startIpcServer(core, socketPath);
  const notifications = [];
  core.setNotifier(async (txt) => {
    notifications.push(txt);
  });
  try {
    const mode = fs.statSync(socketPath).mode & 0o777;
    assert.equal(mode, 0o600);

    const health = await unixRequest(socketPath, 'GET', '/health');
    assert.equal(health.statusCode, 200);
    assert.equal(health.data.whatsappConnected, true);
    assert.equal(health.data.agents[0].id, 'sysadmin');

    const tasks = await unixRequest(socketPath, 'GET', '/tasks');
    assert.equal(tasks.statusCode, 200);
    assert.deepEqual(tasks.data.activeTasks, []);

    const notify = await unixRequest(socketPath, 'POST', '/notify', {
      text: 'Tarea de prueba completada',
    });
    assert.equal(notify.statusCode, 200);
    assert.equal(notify.data.ok, true);
    assert.deepEqual(notifications, ['Tarea de prueba completada']);

    const msg = await unixRequest(socketPath, 'POST', '/message', {
      text: 'hola desde agy',
      source: 'agy',
    });
    assert.equal(msg.statusCode, 200);
    assert.equal(msg.data.ok, true);
    assert.equal(msg.data.reply, 'echo(agy): hola desde agy');
  } finally {
    await ipc.close();
  }

  assert.equal(fs.existsSync(socketPath), false);
});

test('LongTermMemory persists facts with 0600 perms and integrates with core commands', async () => {
  const memPath = path.join(os.tmpdir(), `asistente-mem-${process.pid}-${Date.now()}.md`);
  const memory = new LongTermMemory(memPath);
  const core = new PersonalAssistantCore({
    approvalStore: new ApprovalStore(60),
    memory,
    agent: createFakeAgent(),
  });

  try {
    const addRes = await core.handleText('/recordar Nagstamon es un Flatpak (de.nagstamon.nagstamon)', {
      source: 'cli',
    });
    assert.match(addRes.reply, /Guardado en memoria/);
    assert.equal(fs.statSync(memPath).mode & 0o777, 0o600);

    const dupRes = await core.handleText('/recordar Nagstamon es un Flatpak (de.nagstamon.nagstamon)', {
      source: 'cli',
    });
    assert.match(dupRes.reply, /Ya tenía guardado/);

    const listRes = await core.handleText('/memoria', { source: 'whatsapp' });
    assert.match(listRes.reply, /Nagstamon/);

    const delRes = await core.handleText('/olvidar nagstamon', { source: 'cli' });
    assert.match(delRes.reply, /Eliminados 1/);
    assert.equal(memory.listFacts().length, 0);

    const soul = loadSoulPrompt();
    assert.ok(soul.length > 100, 'SOUL.md should be loaded');
    assert.match(soul, /nunca puedes leer/i);
    assert.match(soul, /\/home\/jgonzalezr\/molins/);
    for (const envName of [
      'LOGIN_ASISTENTE',
      'GEMINI_API',
      'ASISTENTE_GITHUB_REPO',
      'ASISTENTE_GITHUB_PAT',
      'ASISTENTE_GITHUB_USER',
    ]) {
      assert.ok(soul.includes(envName), `SOUL.md should list authorized env var ${envName}`);
    }
  } finally {
    if (fs.existsSync(memPath)) fs.unlinkSync(memPath);
  }
});

test('formatForWhatsApp converts Markdown safely and shouldBypassDebounce classifies properly', () => {
  const md = [
    '### Estado del sistema',
    '**Disco:** ok con `**no_tocar**`',
    '- Primer punto',
    '```js',
    'const x = "**raw**";',
    '```',
  ].join('\n');

  const wa = formatForWhatsApp(md);
  assert.match(wa, /^\*Estado del sistema\*/m);
  assert.match(wa, /\*Disco:\* ok con `\*\*no_tocar\*\*`/);
  assert.match(wa, /^• Primer punto/m);
  assert.match(wa, /const x = "\*\*raw\*\*";/);

  assert.equal(shouldBypassDebounce('/estado'), true);
  assert.equal(shouldBypassDebounce('si'), true);
  assert.equal(shouldBypassDebounce('aprobar A1B2'), true);
  assert.equal(shouldBypassDebounce('hola revisa el disco'), false);
});

test('PersonalAssistantCore.enqueue enforces per-turn timeout without breaking subsequent turns', async () => {
  const core = new PersonalAssistantCore({
    approvalStore: new ApprovalStore(60),
    agent: createFakeAgent(),
    turnTimeoutMs: 60,
  });

  await assert.rejects(
    () => core.enqueue(() => new Promise((resolve) => setTimeout(resolve, 300))),
    /Tiempo máximo por turno agotado/
  );

  const next = await core.enqueue(() => Promise.resolve('recovered'));
  assert.equal(next, 'recovered');
});
