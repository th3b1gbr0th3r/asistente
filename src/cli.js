#!/usr/bin/env node
import http from 'node:http';
import readline from 'node:readline';
import { config, validateRuntimeConfig } from './config.js';
import { PersonalAssistantCore } from './core.js';
import { redactSecrets } from './security.js';

function ipcRequest(method, pathName, body = null, socketPath = config.socketPath) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const req = http.request(
      {
        socketPath,
        path: pathName,
        method,
        headers:
          payload !== null
            ? {
                'Content-Type': 'application/json; charset=utf-8',
                'Content-Length': Buffer.byteLength(payload),
              }
            : {},
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          try {
            const parsed = JSON.parse(raw);
            resolve({ statusCode: res.statusCode, data: parsed });
          } catch {
            resolve({ statusCode: res.statusCode, data: { ok: false, error: raw } });
          }
        });
      }
    );

    req.on('error', reject);
    req.setTimeout(120000, () => {
      req.destroy(new Error('Timeout esperando respuesta del asistente.'));
    });

    if (payload !== null) {
      req.write(payload);
    }
    req.end();
  });
}

function parseCliArgs(argv) {
  const opts = {
    json: false,
    agy: false,
    standalone: false,
    status: false,
    tasks: false,
    notify: false,
    notifyImage: null,
    help: false,
    agentId: null,
    textParts: [],
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--agy') {
      opts.agy = true;
    } else if (arg === '--standalone') {
      opts.standalone = true;
    } else if (arg === '--status') {
      opts.status = true;
    } else if (arg === '--tasks') {
      opts.tasks = true;
    } else if (arg === '--notify') {
      opts.notify = true;
    } else if (arg === '--notify-image' && argv[i + 1]) {
      opts.notifyImage = argv[i + 1];
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--agent' && argv[i + 1]) {
      opts.agentId = argv[i + 1];
      i += 1;
    } else {
      opts.textParts.push(arg);
    }
  }

  return opts;
}

function printHelp() {
  console.log(
    [
      'Uso: asistente [opciones] [mensaje]',
      '',
      'Ejemplos:',
      '  asistente "¿cómo va el disco y la RAM?"',
      '  asistente @sysadmin "revisa servicios fallidos"',
      '  asistente /estado',
      '  asistente /agentes',
      '  asistente /pendientes',
      '  asistente aprobar A1B2',
      '  asistente                  (modo chat interactivo)',
      '',
      'Opciones:',
      '  --agent <id>   Dirige la consulta a un agente concreto (ej. sysadmin)',
      '  --agy          Marca el canal como agy CLI',
      '  --json         Devuelve la respuesta en formato JSON',
      '  --status       Muestra el estado del servicio en JSON o texto',
      '  --tasks        Muestra las tareas activas en curso',
      '  --notify       Envía un aviso directo al chat "Tú" de WhatsApp',
      '  --notify-image <ruta> [texto]  Envía una imagen de data/ al chat "Tú" de WhatsApp',
      '  --standalone   Ejecuta sin conectar al daemon en segundo plano',
      '  -h, --help     Muestra esta ayuda',
    ].join('\n')
  );
}

function isDaemonUnavailableError(err) {
  return err && (err.code === 'ENOENT' || err.code === 'ECONNREFUSED');
}

async function createStandaloneCore() {
  const errors = validateRuntimeConfig();
  if (errors.length > 0) {
    throw new Error(errors.join(' '));
  }
  return new PersonalAssistantCore();
}

async function sendOneMessage(text, opts, standaloneCoreRef) {
  const source = opts.agy ? 'agy' : 'cli';

  if (!opts.standalone) {
    try {
      const { statusCode, data } = await ipcRequest('POST', '/message', {
        text,
        source,
        agentId: opts.agentId,
      });
      if (statusCode >= 400 || !data.ok) {
        throw new Error(data.error || `Error HTTP ${statusCode}`);
      }
      return data;
    } catch (err) {
      if (!isDaemonUnavailableError(err)) {
        throw err;
      }
      if (!opts.json && !standaloneCoreRef.warned) {
        console.error(
          'ℹ️  Servicio en segundo plano no activo; ejecutando en modo local (para compartir estado con WhatsApp activa asistente.service).'
        );
        standaloneCoreRef.warned = true;
      }
    }
  }

  if (!standaloneCoreRef.core) {
    standaloneCoreRef.core = await createStandaloneCore();
  }
  const result = await standaloneCoreRef.core.enqueue(() =>
    standaloneCoreRef.core.handleText(text, { source, agentId: opts.agentId })
  );
  return {
    ok: !result.error,
    reply: result.reply,
    messages: result.messages,
    pendingCount: standaloneCoreRef.core.approvalStore.list().length,
  };
}

async function runRepl(opts, standaloneCoreRef) {
  console.log('🤖 Asistente Personal (modo interactivo). Escribe /ayuda o /salir.');
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: 'tú> ',
  });

  rl.prompt();

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) {
      rl.prompt();
      continue;
    }
    if (trimmed === '/salir' || trimmed === '/exit' || trimmed === '/quit') {
      break;
    }
    try {
      const res = await sendOneMessage(trimmed, opts, standaloneCoreRef);
      console.log(`\n${res.reply}\n`);
    } catch (err) {
      console.error(`\n❌ ${redactSecrets(err?.message || String(err))}\n`);
    }
    rl.prompt();
  }

  rl.close();
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  if (opts.status) {
    try {
      const { data } = await ipcRequest('GET', '/health');
      if (opts.json) {
        console.log(JSON.stringify(data, null, 2));
      } else {
        console.log(
          [
            `Servicio: activo ✅ (socket ${data.socketPath})`,
            `WhatsApp: ${data.whatsappConnected ? `conectado ✅ (${data.whatsappUser})` : 'desconectado ⚠️'}`,
            `Modelo: ${data.model}`,
            `Agentes: ${(data.agents || []).map((a) => `@${a.id}`).join(', ')}`,
            `Pendientes: ${data.pendingCount} | Memoria: ${data.historyCount}/${data.maxHistoryMessages}`,
          ].join('\n')
        );
      }
      return;
    } catch (err) {
      if (isDaemonUnavailableError(err)) {
        const payload = { ok: false, running: false, socketPath: config.socketPath };
        if (opts.json) {
          console.log(JSON.stringify(payload, null, 2));
        } else {
          console.log(`Servicio: detenido ⚠️ (no existe ${config.socketPath})`);
        }
        process.exit(1);
      }
      throw err;
    }
  }

  if (opts.tasks) {
    const { data } = await ipcRequest('GET', '/tasks');
    if (opts.json) {
      console.log(JSON.stringify(data, null, 2));
    } else if (!data.activeTasks || data.activeTasks.length === 0) {
      console.log('No hay tareas activas ejecutándose en este momento.');
    } else {
      for (const t of data.activeTasks) {
        const secs = Math.max(0, Math.round((Date.now() - t.startedAt) / 1000));
        console.log(`• [${t.source}] ${t.summary} — ${t.currentStep} (${secs}s)`);
      }
    }
    return;
  }

  if (opts.notifyImage) {
    const caption = opts.textParts.join(' ').trim();
    const { statusCode, data } = await ipcRequest('POST', '/notify-image', {
      imagePath: opts.notifyImage,
      caption,
    });
    if (statusCode >= 400 || !data.ok) {
      throw new Error(data.error || `Error HTTP ${statusCode}`);
    }
    if (opts.json) {
      console.log(JSON.stringify(data, null, 2));
    } else {
      console.log('✅ Imagen enviada a WhatsApp.');
    }
    return;
  }

  if (opts.notify) {
    const notice = opts.textParts.join(' ').trim();
    if (!notice) {
      throw new Error('Uso: asistente --notify "<mensaje para WhatsApp>"');
    }
    const { statusCode, data } = await ipcRequest('POST', '/notify', { text: notice });
    if (statusCode >= 400 || !data.ok) {
      throw new Error(data.error || `Error HTTP ${statusCode}`);
    }
    if (opts.json) {
      console.log(JSON.stringify(data, null, 2));
    } else {
      console.log('✅ Notificación enviada a WhatsApp.');
    }
    return;
  }

  const standaloneCoreRef = { core: null, warned: false };
  const message = opts.textParts.join(' ').trim();

  if (!message) {
    await runRepl(opts, standaloneCoreRef);
    return;
  }

  const res = await sendOneMessage(message, opts, standaloneCoreRef);
  if (opts.json) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(res.reply);
  }
}

main().catch((err) => {
  console.error(`❌ ${redactSecrets(err?.message || String(err))}`);
  process.exit(1);
});
