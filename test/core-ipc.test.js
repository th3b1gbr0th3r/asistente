import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AssistantAgent } from '../src/agent.js';
import { AgentRegistry, createDefaultRegistry } from '../src/agents/index.js';
import { PersonalAssistantCore, parseAgentMention } from '../src/core.js';
import { startIpcServer } from '../src/ipc-server.js';
import { LongTermMemory, loadSoulPrompt } from '../src/memory.js';
import { ApprovalStore } from '../src/security.js';
import {
  classifyZeroGeminiQuery,
  extractWeatherLocation,
  fetchGoogleNews,
  fetchOpenMeteoWeather,
  searchPublicApis,
} from '../src/web-search.js';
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

test('AgentRegistry registers default sysadmin and linkedin agents and prevents duplicate tool names', () => {
  const registry = createDefaultRegistry();
  const agents = registry.list();
  assert.equal(agents.length, 3);
  assert.deepEqual(
    agents.map((a) => a.id),
    ['sysadmin', 'linkedin', 'marketing']
  );
  assert.ok(agents[0].tools.includes('lock_screen'));
  assert.ok(agents[0].tools.includes('run_readonly_command'));
  assert.ok(agents[0].tools.includes('propose_admin_command'));
  assert.ok(agents[1].tools.includes('linkedin_create_draft'));
  assert.ok(agents[1].tools.includes('linkedin_propose_publish'));
  assert.ok(agents[2].tools.includes('marketing_list_posts'));
  assert.ok(agents[2].tools.includes('marketing_get_playbook'));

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
      'LINKEDIN_CLIENT_ID',
      'LINKEDIN_CLIENT_SECRET',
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

test('AssistantAgent.handleToolCall supports base web_search with opt-in Google Search grounding and source dedup', async () => {
  const memPath = path.join(os.tmpdir(), `asistente-web-mem-${process.pid}-${Date.now()}.md`);
  const agent = new AssistantAgent(
    new ApprovalStore(60),
    createDefaultRegistry(),
    new LongTermMemory(memPath)
  );

  let capturedReq = null;
  agent.ai = {
    models: {
      async generateContent(req) {
        capturedReq = req;
        return {
          text: 'Node.js 22 LTS es la versión recomendada.',
          candidates: [
            {
              groundingMetadata: {
                groundingChunks: [
                  { web: { title: 'Node.js Releases', uri: 'https://nodejs.org/en/about/previous-releases' } },
                  { web: { title: 'Node.js Duplicado', uri: 'https://nodejs.org/en/about/previous-releases' } },
                  { web: { title: 'Wikipedia Node.js', uri: 'https://es.wikipedia.org/wiki/Node.js' } },
                ],
              },
            },
          ],
        };
      },
    },
  };

  const prevFlag = process.env.GEMINI_WEB_GROUNDING;
  process.env.GEMINI_WEB_GROUNDING = 'true';
  try {
    const res = await agent.handleToolCall({
      name: 'web_search',
      args: { query: 'última versión estable de Node.js' },
    });

    assert.equal(res.status, 'ok');
    assert.equal(res.provider, 'google-search');
    assert.match(res.answer, /Node\.js 22/);
    assert.equal(res.sources.length, 2);
    assert.equal(res.sources[0].uri, 'https://nodejs.org/en/about/previous-releases');
    assert.deepEqual(capturedReq.config.tools, [{ googleSearch: {} }]);

    const emptyRes = await agent.handleToolCall({
      name: 'web_search',
      args: { query: '   ' },
    });
    assert.equal(emptyRes.status, 'error');
  } finally {
    if (prevFlag === undefined) delete process.env.GEMINI_WEB_GROUNDING;
    else process.env.GEMINI_WEB_GROUNDING = prevFlag;
    if (fs.existsSync(memPath)) fs.unlinkSync(memPath);
  }
});

test('PersonalAssistantCore answers weather, news, and /buscar with ZERO Gemini API calls while keeping sysadmin agentic', async () => {
  assert.deepEqual(classifyZeroGeminiQuery('dime el tiempo de hoy en barcelona'), {
    kind: 'weather',
    location: 'barcelona',
  });
  assert.deepEqual(classifyZeroGeminiQuery('tiempo en Palma de Mallorca'), {
    kind: 'weather',
    location: 'Palma de Mallorca',
  });
  assert.deepEqual(classifyZeroGeminiQuery('noticias recientes sobre Linux'), {
    kind: 'news',
    topic: 'Linux',
  });
  assert.equal(classifyZeroGeminiQuery('revisa el disco y dime el tiempo en barcelona'), null);
  assert.equal(classifyZeroGeminiQuery('revisa los logs de nginx y noticias de nginx'), null);

  const fakeAgent = createFakeAgent();
  fakeAgent.appendToHistory = (role, text) => {
    fakeAgent.history.push({ role, parts: [{ text }] });
  };

  const core = new PersonalAssistantCore({
    approvalStore: new ApprovalStore(60),
    agent: fakeAgent,
    webSearch: {
      classifyZeroGeminiQuery,
      async fetchOpenMeteoWeather(loc) {
        return { status: 'ok', provider: 'open-meteo', answer: `*Tiempo en ${loc}:* 15 °C`, sources: [] };
      },
      async fetchGoogleNews(topic) {
        return { status: 'ok', provider: 'google-news-rss', answer: `*Noticias ${topic}:* Titular 1`, sources: [] };
      },
      async searchPublicApis(q) {
        return { status: 'ok', provider: 'public-apis', answer: `*Resultado ${q}*`, sources: [] };
      },
    },
  });

  const wxRes = await core.handleText('dime el tiempo de hoy en barcelona', { source: 'cli' });
  assert.match(wxRes.reply, /Tiempo en barcelona/);
  assert.equal(fakeAgent.calls.length, 0, 'Weather must not call Gemini');

  const newsRes = await core.handleText('noticias recientes sobre Linux', { source: 'whatsapp' });
  assert.match(newsRes.reply, /Noticias Linux/);
  assert.equal(fakeAgent.calls.length, 0, 'News must not call Gemini');

  const slashWx = await core.handleText('/tiempo Madrid', { source: 'cli' });
  assert.match(slashWx.reply, /Tiempo en Madrid/);
  const slashNews = await core.handleText('/noticias IA', { source: 'cli' });
  assert.match(slashNews.reply, /Noticias IA/);
  const slashSearch = await core.handleText('/buscar Node.js', { source: 'cli' });
  assert.match(slashSearch.reply, /Resultado Node\.js/);
  assert.equal(fakeAgent.calls.length, 0, 'Direct /tiempo, /noticias, /buscar must not call Gemini');

  // Compound sysadmin + weather request MUST still go to Gemini agent
  const compound = await core.handleText('revisa el disco y dime el tiempo en barcelona', { source: 'cli' });
  assert.match(compound.reply, /echo\(cli\): revisa el disco/);
  assert.equal(fakeAgent.calls.length, 1);

  // Explicit @sysadmin always goes to Gemini
  await core.handleText('@sysadmin revisa uptime', { source: 'cli' });
  assert.equal(fakeAgent.calls.length, 2);
});

test('web-search helpers extract weather locations and parse Open-Meteo and public APIs', async () => {
  assert.equal(extractWeatherLocation('que tiempo hace hoy en barcelona'), 'barcelona');
  assert.equal(extractWeatherLocation('va a llover mañana en Madrid?'), 'Madrid');
  assert.equal(extractWeatherLocation('última versión de Node.js'), null);

  const mockFetch = async (url) => {
    const s = String(url);
    if (s.includes('geocoding-api.open-meteo.com')) {
      return {
        ok: true,
        async json() {
          return {
            results: [{ name: 'Barcelona', admin1: 'Cataluña', country: 'España', latitude: 41.39, longitude: 2.16 }],
          };
        },
      };
    }
    if (s.includes('api.open-meteo.com')) {
      return {
        ok: true,
        async json() {
          return {
            timezone: 'Europe/Madrid',
            current: {
              time: '2026-12-08T11:00',
              temperature_2m: 12.5,
              apparent_temperature: 11.2,
              relative_humidity_2m: 65,
              precipitation: 0,
              weather_code: 2,
              wind_speed_10m: 9.4,
            },
            daily: {
              time: ['2026-12-08'],
              weather_code: [2],
              temperature_2m_min: [8.1],
              temperature_2m_max: [15.3],
              precipitation_probability_max: [10],
            },
          };
        },
      };
    }
    if (s.includes('api.duckduckgo.com')) {
      return {
        ok: true,
        async json() {
          return {
            Heading: 'Node.js',
            AbstractSource: 'Wikipedia',
            AbstractText: 'Entorno de ejecución JavaScript.',
            AbstractURL: 'https://es.wikipedia.org/wiki/Node.js',
          };
        },
      };
    }
    if (s.includes('es.wikipedia.org')) {
      return {
        ok: true,
        async json() {
          return { query: { search: [{ title: 'Node.js', snippet: 'Runtime <b>JS</b>' }] } };
        },
      };
    }
    if (s.includes('news.google.com')) {
      return {
        ok: true,
        async text() {
          return '<rss><channel><item><title>Node.js actualiza LTS</title><link>https://example.com/node</link><pubDate>Tue, 08 Dec 2026</pubDate><source>Tech</source></item></channel></rss>';
        },
      };
    }
    throw new Error(`Unexpected URL: ${s}`);
  };

  const wx = await fetchOpenMeteoWeather('Barcelona', mockFetch);
  assert.equal(wx.status, 'ok');
  assert.equal(wx.provider, 'open-meteo');
  assert.match(wx.answer, /12\.5 °C/);
  assert.match(wx.answer, /Parcialmente nublado/);

  const pub = await searchPublicApis('Node.js', mockFetch);
  assert.equal(pub.status, 'ok');
  assert.equal(pub.provider, 'public-apis');
  assert.match(pub.answer, /Node\.js actualiza LTS/);
  assert.ok(pub.sources.length >= 2);
});
