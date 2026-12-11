import { AssistantAgent } from './agent.js';
import { createDefaultRegistry } from './agents/index.js';
import { config, getAuthorizedEnvStatus } from './config.js';
import { executeApprovedCommand } from './executor.js';
import { getLinkedInStatus } from './linkedin-client.js';
import { LongTermMemory } from './memory.js';
import { ApprovalStore, redactSecrets, writeAuditLog } from './security.js';
import {
  classifyZeroGeminiQuery,
  fetchGoogleNews,
  fetchOpenMeteoWeather,
  searchPublicApis,
} from './web-search.js';

export function formatPendingList(items) {
  if (items.length === 0) {
    return 'No hay acciones pendientes de aprobación.';
  }
  const lines = items.map((item) => {
    const secsLeft = Math.max(0, Math.round((item.expiresAt - Date.now()) / 1000));
    if (item.kind === 'agent_action') {
      return [
        `• *ID:* \`${item.id}\` [@${item.agentId}] (${item.riskLevel}, expira en ${secsLeft}s)`,
        `  *Acción:* ${item.summary || item.action}`,
        item.reason ? `  *Motivo:* ${item.reason}` : '',
      ]
        .filter(Boolean)
        .join('\n');
    }
    const prefix = item.useSudo ? 'sudo ' : '';
    return [
      `• *ID:* \`${item.id}\` (${item.riskLevel}, expira en ${secsLeft}s)`,
      `  *Cmd:* \`${prefix}${item.command}\``,
      item.reason ? `  *Motivo:* ${item.reason}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  });
  return `*Acciones pendientes:*\n\n${lines.join('\n\n')}\n\nResponde \`aprobar <ID>\` o \`rechazar <ID>\`.`;
}

export function formatAgentsList(agents) {
  if (agents.length === 0) {
    return 'No hay agentes especialistas registrados.';
  }
  const lines = agents.map(
    (a) =>
      `• *@${a.id}* — *${a.name}*\n  ${a.description}\n  _Herramientas:_ ${a.tools.map((t) => `\`${t}\``).join(', ') || 'ninguna'}`
  );
  return `*Agentes disponibles (${agents.length}):*\n\n${lines.join('\n\n')}\n\nPuedes hablar en lenguaje natural o dirigirte a uno con \`@<agente> <mensaje>\`.`;
}

export function parseApprovalCommand(text) {
  const cleaned = String(text || '')
    .trim()
    .replace(/^[¡¿]+|[.!?]+$/g, '')
    .trim();
  const approveMatch = cleaned.match(/^(?:aprobar|si|sí|ok|confirmar|ejecutar)(?:\s+([a-f0-9]{4}))?$/i);
  if (approveMatch) {
    return { action: 'approve', id: approveMatch[1]?.toUpperCase() || null };
  }
  const rejectMatch = cleaned.match(/^(?:rechazar|no|cancelar|denegar)(?:\s+([a-f0-9]{4}))?$/i);
  if (rejectMatch) {
    return { action: 'reject', id: rejectMatch[1]?.toUpperCase() || null };
  }
  return null;
}

export function parseAgentMention(text, registry) {
  const match = text.trim().match(/^@([a-z0-9_-]+)(?:\s+([\s\S]+))?$/i);
  if (!match) return { agentId: null, message: text.trim() };
  const candidate = match[1].toLowerCase();
  if (!registry.get(candidate)) {
    return { agentId: null, unknownAgent: candidate, message: (match[2] || '').trim() };
  }
  return { agentId: candidate, message: (match[2] || '').trim() };
}

export function formatActiveTasks(tasks) {
  if (tasks.length === 0) {
    return 'No hay tareas activas ejecutándose en este momento.';
  }
  const lines = tasks.map((t) => {
    const secs = Math.max(0, Math.round((Date.now() - t.startedAt) / 1000));
    return `• *[${t.source}]* ${t.summary} — _${t.currentStep}_ (${secs}s)`;
  });
  return `*Tareas activas (${tasks.length}):*\n\n${lines.join('\n')}`;
}

function describeToolStep(toolName, args = {}) {
  if (toolName === 'run_readonly_command') {
    const cmd = String(args.command || '').slice(0, 60);
    return `consultando \`${cmd}\``;
  }
  if (toolName === 'propose_admin_command') {
    return 'preparando propuesta de comando';
  }
  if (toolName === 'lock_screen') {
    return 'bloqueando pantalla';
  }
  if (toolName === 'remember_fact') {
    return 'guardando en memoria';
  }
  if (toolName === 'forget_fact') {
    return 'actualizando memoria';
  }
  if (toolName === 'web_search') {
    const q = String(args.query || '').slice(0, 60);
    return q ? `buscando en internet: "${q}"` : 'buscando en internet';
  }
  if (toolName === 'linkedin_create_draft') {
    return 'generando borrador y diagrama de LinkedIn';
  }
  if (toolName === 'linkedin_propose_publish') {
    return 'preparando propuesta de publicación en LinkedIn';
  }
  if (toolName === 'marketing_list_posts' || toolName === 'marketing_read_post') {
    return 'consultando archivo de publicaciones (@marketing)';
  }
  if (toolName === 'marketing_get_playbook') {
    return 'consultando playbook de marketing';
  }
  if (toolName === 'marketing_update_post_notes') {
    return 'guardando aprendizajes en el archivo de marketing';
  }
  return `ejecutando \`${toolName}\``;
}

/**
 * Shared personal assistant core used by both WhatsApp and local CLI / agy IPC channels.
 */
export class PersonalAssistantCore {
  constructor({
    approvalStore = new ApprovalStore(config.approvalTtlSeconds),
    registry = createDefaultRegistry(),
    memory = new LongTermMemory(config.memoryPath),
    agent = null,
    executor = executeApprovedCommand,
    webSearch = {
      classifyZeroGeminiQuery,
      fetchOpenMeteoWeather,
      fetchGoogleNews,
      searchPublicApis,
    },
    turnTimeoutMs = config.turnTimeoutMs,
  } = {}) {
    this.approvalStore = approvalStore;
    this.registry = registry;
    this.memory = memory;
    this.agent = agent || new AssistantAgent(this.approvalStore, this.registry, this.memory);
    this.executor = executor;
    this.webSearch = webSearch;
    this.turnTimeoutMs = turnTimeoutMs;
    this.queue = Promise.resolve();
    this.notifier = null;
    this.imageNotifier = null;
    this.activeTasks = new Map();
    this.taskSeq = 0;
    this.whatsappState = {
      connected: false,
      user: null,
    };
  }

  setNotifier(fn) {
    this.notifier = typeof fn === 'function' ? fn : null;
  }

  setImageNotifier(fn) {
    this.imageNotifier = typeof fn === 'function' ? fn : null;
  }

  async notifyWhatsAppImage(imagePath, caption = '') {
    const cleanCaption = redactSecrets(String(caption || '').trim());
    if (!imagePath) return { ok: false, error: 'Ruta de imagen vacía.' };
    if (!this.imageNotifier || !this.whatsappState.connected) {
      return { ok: false, error: 'WhatsApp no está conectado en este momento.' };
    }
    await this.imageNotifier(imagePath, cleanCaption);
    writeAuditLog('whatsapp_notify_image', { captionLength: cleanCaption.length });
    return { ok: true };
  }

  async notifyWhatsApp(text) {
    const clean = redactSecrets(String(text || '').trim());
    if (!clean) return { ok: false, error: 'Mensaje de notificación vacío.' };
    if (!this.notifier || !this.whatsappState.connected) {
      return { ok: false, error: 'WhatsApp no está conectado en este momento.' };
    }
    await this.notifier(clean);
    writeAuditLog('whatsapp_notify', { length: clean.length });
    return { ok: true };
  }

  listActiveTasks() {
    return Array.from(this.activeTasks.values()).map((t) => ({ ...t }));
  }

  setWhatsAppStatus({ connected, user = null }) {
    this.whatsappState = {
      connected: Boolean(connected),
      user: user || this.whatsappState.user,
    };
  }

  getStatus() {
    return {
      ok: true,
      model: config.geminiModel,
      uptimeSeconds: Math.floor(process.uptime()),
      rootPasswordConfigured: Boolean(config.rootPassword),
      authorizedEnvVars: getAuthorizedEnvStatus(),
      linkedin: getLinkedInStatus(),
      whatsappConnected: this.whatsappState.connected,
      whatsappUser: this.whatsappState.user,
      pendingCount: this.approvalStore.list().length,
      activeTasksCount: this.activeTasks.size,
      historyCount: this.agent.history.length,
      maxHistoryMessages: config.maxHistoryMessages,
      memoryFactsCount: this.memory.listFacts().length,
      agents: this.registry.list(),
      socketPath: config.socketPath,
    };
  }

  /**
   * Serializes incoming tasks across WhatsApp and CLI/agy with a per-turn safety timeout
   * so no stalled network call can ever freeze subsequent messages.
   */
  enqueue(fn) {
    const runWithTimeout = () => {
      if (!this.turnTimeoutMs || this.turnTimeoutMs <= 0) {
        return fn();
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`Tiempo máximo por turno agotado (${Math.round(this.turnTimeoutMs / 1000)}s).`));
        }, this.turnTimeoutMs);
        timer.unref();

        Promise.resolve()
          .then(fn)
          .then(
            (val) => {
              clearTimeout(timer);
              resolve(val);
            },
            (err) => {
              clearTimeout(timer);
              reject(err);
            }
          );
      });
    };

    const next = this.queue.then(runWithTimeout);
    this.queue = next.catch(() => {});
    return next;
  }

  async handleText(text, { source = 'whatsapp', fromVoice = false, agentId = null, onProgress = null } = {}) {
    const trimmed = String(text || '').trim();
    if (!trimmed) return { messages: [], reply: '' };

    const emitted = [];
    const emit = async (msg) => {
      const safe = redactSecrets(msg);
      emitted.push(safe);
      if (onProgress) {
        await onProgress(safe);
      }
    };

    const lower = trimmed.toLowerCase();
    const voiceCmd = fromVoice
      ? lower.replace(/^[¡¿]+|[.!?]+$/g, '').replace(/^barra\s+/, '/').trim()
      : lower;
    const cmdKey =
      fromVoice &&
      [
        'ayuda',
        'help',
        'agentes',
        'agents',
        'pendientes',
        'tareas',
        'tasks',
        'estado',
        'status',
        'limpiar',
        'reset',
        'memoria',
        'memory',
      ].includes(voiceCmd)
        ? `/${voiceCmd}`
        : voiceCmd;

    if (cmdKey === '/ayuda' || cmdKey === '/help') {
      await emit(
        [
          '*Asistente Personal Linux (Gemini)*',
          '',
          'Puedes escribirme por *WhatsApp* (texto o *notas de voz*) o desde la terminal / *agy CLI* (`asistente "..."`).',
          '',
          '*Comandos rápidos:*',
          '• `aprobar <ID>` o `si` — ejecuta un comando pendiente (por texto)',
          '• `rechazar <ID>` o `no` — cancela un comando pendiente',
          '• `/pendientes` — lista comandos esperando confirmación',
          '• `/tareas` — muestra las tareas activas en curso',
          '• `/agentes` — lista los agentes especialistas activos',
          '• `@<agente> <mensaje>` — dirige un mensaje a un agente concreto (ej. `@sysadmin ...`)',
          '• `/memoria` | `/recordar <hecho>` | `/olvidar <texto>` — memoria a largo plazo',
          '• `/tiempo <ciudad>` | `/noticias [tema]` | `/buscar <texto>` — consultas directas sin gastar cuota Gemini',
          '• `/estado` — estado del asistente, WhatsApp y entorno',
          '• `/limpiar` — reinicia el historial reciente (conserva la memoria a largo plazo)',
          '• `/ayuda` — muestra este mensaje',
        ].join('\n')
      );
      return { messages: emitted, reply: emitted.join('\n\n') };
    }

    if (cmdKey === '/tareas' || cmdKey === '/tasks') {
      await emit(formatActiveTasks(this.listActiveTasks()));
      return { messages: emitted, reply: emitted.join('\n\n') };
    }

    if (cmdKey === '/memoria' || cmdKey === '/memory') {
      const facts = this.memory.listFacts();
      const body =
        facts.length === 0
          ? 'No hay hechos guardados en la memoria a largo plazo.\nUsa `/recordar <hecho>` o pídeme que recuerde algo.'
          : `*Memoria a largo plazo (${facts.length}):*\n\n${facts.map((f) => `• ${f}`).join('\n')}\n\nUsa \`/recordar <hecho>\` o \`/olvidar <texto>\` para gestionarla.`;
      await emit(body);
      return { messages: emitted, reply: emitted.join('\n\n') };
    }

    if (lower.startsWith('/recordar ')) {
      const fact = trimmed.slice('/recordar '.length).trim();
      const res = this.memory.addFact(fact);
      await emit(
        res.added
          ? `🧠 Guardado en memoria a largo plazo: _${res.fact}_`
          : res.duplicate
            ? `Ya tenía guardado ese hecho: _${res.fact}_`
            : 'Indica el hecho que quieres recordar: `/recordar <texto>`.'
      );
      return { messages: emitted, reply: emitted.join('\n\n') };
    }

    if (lower.startsWith('/olvidar ')) {
      const query = trimmed.slice('/olvidar '.length).trim();
      const res = this.memory.removeFact(query);
      await emit(
        res.removed > 0
          ? `🗑️ Eliminados ${res.removed} elemento(s) de la memoria a largo plazo.`
          : 'No encontré ningún hecho en memoria que coincida con ese texto.'
      );
      return { messages: emitted, reply: emitted.join('\n\n') };
    }

    if (lower.startsWith('/tiempo ') || lower.startsWith('/clima ')) {
      const city = trimmed.replace(/^\/(?:tiempo|clima)\s+/i, '').trim();
      if (!city) {
        await emit('Indica una ciudad: `/tiempo Barcelona`');
        return { messages: emitted, reply: emitted.join('\n\n') };
      }
      try {
        const wx = await this.webSearch.fetchOpenMeteoWeather(city);
        writeAuditLog('fastpath_weather', { source, ok: Boolean(wx), geminiCalls: 0 });
        const reply = wx
          ? wx.answer
          : `No encontré datos meteorológicos para "${city}". Prueba con otra ciudad.`;
        this.agent.appendToHistory?.('user', `[Canal: ${source}] ${trimmed}`);
        this.agent.appendToHistory?.('model', reply);
        await emit(reply);
      } catch (err) {
        writeAuditLog('fastpath_weather_error', { source, error: err?.message || String(err), geminiCalls: 0 });
        await emit(`No pude consultar el tiempo en este momento: ${redactSecrets(err?.message || 'Error de red')}`);
      }
      return { messages: emitted, reply: emitted.join('\n\n') };
    }

    if (lower === '/noticias' || lower.startsWith('/noticias ')) {
      const topic = trimmed.replace(/^\/noticias\s*/i, '').trim() || 'España';
      try {
        const news = await this.webSearch.fetchGoogleNews(topic);
        writeAuditLog('fastpath_news', { source, ok: Boolean(news), geminiCalls: 0 });
        const reply = news
          ? news.answer
          : `No encontré noticias recientes sobre "${topic}".`;
        this.agent.appendToHistory?.('user', `[Canal: ${source}] ${trimmed}`);
        this.agent.appendToHistory?.('model', reply);
        await emit(reply);
      } catch (err) {
        writeAuditLog('fastpath_news_error', { source, error: err?.message || String(err), geminiCalls: 0 });
        await emit(`No pude consultar noticias en este momento: ${redactSecrets(err?.message || 'Error de red')}`);
      }
      return { messages: emitted, reply: emitted.join('\n\n') };
    }

    if (lower.startsWith('/buscar ')) {
      const q = trimmed.slice('/buscar '.length).trim();
      if (!q) {
        await emit('Indica qué quieres buscar: `/buscar <consulta>`');
        return { messages: emitted, reply: emitted.join('\n\n') };
      }
      try {
        const res = await this.webSearch.searchPublicApis(q);
        writeAuditLog('fastpath_search', { source, ok: Boolean(res), geminiCalls: 0 });
        const reply = res
          ? res.answer
          : `No encontré resultados públicos para "${q}".`;
        this.agent.appendToHistory?.('user', `[Canal: ${source}] ${trimmed}`);
        this.agent.appendToHistory?.('model', reply);
        await emit(reply);
      } catch (err) {
        writeAuditLog('fastpath_search_error', { source, error: err?.message || String(err), geminiCalls: 0 });
        await emit(`No pude realizar la búsqueda en este momento: ${redactSecrets(err?.message || 'Error de red')}`);
      }
      return { messages: emitted, reply: emitted.join('\n\n') };
    }

    if (cmdKey === '/agentes' || cmdKey === '/agents') {
      await emit(formatAgentsList(this.registry.list()));
      return { messages: emitted, reply: emitted.join('\n\n') };
    }

    if (cmdKey === '/pendientes') {
      await emit(formatPendingList(this.approvalStore.list()));
      return { messages: emitted, reply: emitted.join('\n\n') };
    }

    if (cmdKey === '/limpiar' || cmdKey === '/reset') {
      this.agent.clearHistory();
      const cleared = this.approvalStore.clear();
      await emit(
        `Memoria de conversación reiniciada.${cleared > 0 ? ` Se cancelaron ${cleared} aprobaciones pendientes.` : ''}`
      );
      return { messages: emitted, reply: emitted.join('\n\n') };
    }

    if (cmdKey === '/estado' || cmdKey === '/status') {
      const st = this.getStatus();
      const uptimeMin = Math.floor(st.uptimeSeconds / 60);
      const envMap = Object.fromEntries((st.authorizedEnvVars || []).map((v) => [v.name, v.configured]));
      const githubVars = ['ASISTENTE_GITHUB_USER', 'ASISTENTE_GITHUB_REPO', 'ASISTENTE_GITHUB_PAT'];
      const githubConfiguredCount = githubVars.filter((k) => envMap[k]).length;
      const githubLabel =
        githubConfiguredCount === githubVars.length
          ? 'configuradas ✅'
          : githubConfiguredCount > 0
            ? `parcial (${githubConfiguredCount}/${githubVars.length}) ⚠️`
            : 'NO definidas ⚠️';
      const linkedinLabel = st.linkedin?.authenticated
        ? `conectado ✅ (${st.linkedin.name || 'activo'}, expira en ${st.linkedin.expiresInDays}d)`
        : st.linkedin?.expired
          ? 'token caducado ⚠️ (ejecuta npm run linkedin:auth)'
          : 'pendiente de OAuth ⚠️ (ejecuta npm run linkedin:auth)';
      await emit(
        [
          '*Estado del asistente*',
          `• Modelo Gemini: \`${st.model}\``,
          `• WhatsApp: ${st.whatsappConnected ? `conectado ✅ (${st.whatsappUser || 'activo'})` : 'desconectado ⚠️'}`,
          `• Tiempo activo: ${uptimeMin} min`,
          `• Contraseña root (\`LOGIN_ASISTENTE\`): ${st.rootPasswordConfigured ? 'configurada ✅' : 'NO definida ⚠️'}`,
          `• Variables GitHub autorizadas (\`ASISTENTE_GITHUB_*\`): ${githubLabel}`,
          `• LinkedIn (\`@linkedin\`): ${linkedinLabel}`,
          `• Agentes activos: ${st.agents.map((a) => `@${a.id}`).join(', ') || 'ninguno'}`,
          `• Comandos pendientes: ${st.pendingCount}`,
          `• Tareas activas: ${st.activeTasksCount}`,
          `• Historial reciente: ${st.historyCount}/${st.maxHistoryMessages}`,
          `• Memoria a largo plazo: ${st.memoryFactsCount} hecho(s)`,
        ].join('\n')
      );
      return { messages: emitted, reply: emitted.join('\n\n') };
    }

    // Handle approval / rejection replies
    const approvalIntent = parseApprovalCommand(trimmed);
    const pendingItems = this.approvalStore.list();

    if (approvalIntent) {
      const isExplicitKeyword = /^(?:aprobar|rechazar|confirmar|ejecutar|cancelar|denegar)\b/i.test(trimmed);
      if (pendingItems.length > 0 || isExplicitKeyword) {
        if (approvalIntent.action === 'reject') {
          if (!approvalIntent.id && pendingItems.length > 1) {
            await emit(
              `Hay varios comandos pendientes. Indica el ID: \`rechazar <ID>\`.\n\n${formatPendingList(pendingItems)}`
            );
            return { messages: emitted, reply: emitted.join('\n\n') };
          }
          const rejected = this.approvalStore.reject(approvalIntent.id);
          if (!rejected) {
            await emit('No encontré ningún comando pendiente con ese código (puede haber expirado).');
            return { messages: emitted, reply: emitted.join('\n\n') };
          }
          await emit(
            `Cancelado el comando \`${rejected.id}\`: \`${rejected.useSudo ? 'sudo ' : ''}${rejected.command}\``
          );
          return { messages: emitted, reply: emitted.join('\n\n') };
        }

        if (approvalIntent.action === 'approve') {
          if (fromVoice) {
            await emit(
              'Por seguridad, la aprobación de comandos con permisos debe confirmarse escribiendo `aprobar <ID>` o `si` por texto.'
            );
            return { messages: emitted, reply: emitted.join('\n\n') };
          }
          if (!approvalIntent.id && pendingItems.length > 1) {
            await emit(
              `Hay varios comandos pendientes. Indica el ID exacto: \`aprobar <ID>\`.\n\n${formatPendingList(pendingItems)}`
            );
            return { messages: emitted, reply: emitted.join('\n\n') };
          }
          const record = this.approvalStore.take(approvalIntent.id);
          if (!record) {
            await emit('No encontré ningún comando pendiente con ese código (puede haber expirado).');
            return { messages: emitted, reply: emitted.join('\n\n') };
          }

          if (record.kind === 'agent_action') {
            const targetAgent = this.registry.get(record.agentId);
            if (!targetAgent || typeof targetAgent.executeApprovedAction !== 'function') {
              await emit(`El agente \`@${record.agentId}\` no soporta la ejecución de acciones aprobadas.`);
              return { messages: emitted, reply: emitted.join('\n\n') };
            }

            await emit(`Ejecutando \`${record.id}\` (@${record.agentId}): ${record.summary || record.action}...`);
            writeAuditLog('approved_agent_action_exec', {
              id: record.id,
              agentId: record.agentId,
              action: record.action,
            });
            const actionRes = await targetAgent.executeApprovedAction(record, {
              approvalStore: this.approvalStore,
              agent: this.agent,
              memory: this.memory,
              notifyImage: (imagePath, caption) => this.notifyWhatsAppImage(imagePath, caption),
            });
            writeAuditLog('approved_agent_action_result', {
              id: record.id,
              agentId: record.agentId,
              action: record.action,
              ok: Boolean(actionRes?.ok),
            });

            const statusIcon = actionRes?.ok ? '✅' : '❌';
            let body = actionRes?.message || (actionRes?.ok ? 'Acción completada.' : actionRes?.error || 'Error ejecutando la acción.');
            if (actionRes?.ok && actionRes?.postUrl && !body.includes(actionRes.postUrl)) {
              body = `${body}\n• Enlace: ${actionRes.postUrl}`;
            }
            this.agent.appendToHistory?.(
              'user',
              `[Evento del sistema] El usuario aprobó y ejecutó la acción ${record.id} (@${record.agentId}:${record.action}): ${record.summary}`
            );
            this.agent.appendToHistory?.('model', body);
            await emit(`${statusIcon} ${body}`);
            return { messages: emitted, reply: emitted.join('\n\n') };
          }

          const cmdLabel = `${record.useSudo ? 'sudo ' : ''}${record.command}`;
          await emit(`Ejecutando \`${record.id}\`: \`${cmdLabel}\`...`);

          const result = await this.executor(record);
          this.agent.recordCommandExecution({
            id: record.id,
            command: record.command,
            useSudo: record.useSudo,
            result,
          });

          const statusIcon = result.ok ? '✅' : '❌';
          const parts = [
            `${statusIcon} *Resultado* (\`${record.id}\`, exit ${result.exitCode}${result.timedOut ? ', timeout' : ''}):`,
          ];
          if (result.stdout) {
            parts.push(`\`\`\`\n${result.stdout}\n\`\`\``);
          }
          if (result.stderr) {
            parts.push(`*stderr:*\n\`\`\`\n${result.stderr}\n\`\`\``);
          }
          if (!result.stdout && !result.stderr) {
            parts.push('(comando ejecutado sin salida)');
          }
          await emit(parts.join('\n'));
          return { messages: emitted, reply: emitted.join('\n\n') };
        }
      }
    }

    // Optional explicit @agent targeting
    let targetAgentId = agentId || null;
    let promptText = trimmed;
    if (!targetAgentId) {
      const parsed = parseAgentMention(trimmed, this.registry);
      if (parsed.unknownAgent) {
        await emit(
          `No existe el agente \`@${parsed.unknownAgent}\`.\n\n${formatAgentsList(this.registry.list())}`
        );
        return { messages: emitted, reply: emitted.join('\n\n') };
      }
      if (parsed.agentId) {
        if (!parsed.message) {
          const info = this.registry.get(parsed.agentId);
          await emit(`*@${info.id}* (${info.name}): ${info.description}\nEjemplo: \`@${info.id} revisa el espacio en disco\``);
          return { messages: emitted, reply: emitted.join('\n\n') };
        }
        targetAgentId = parsed.agentId;
        promptText = parsed.message;
      }
    } else if (!this.registry.get(targetAgentId)) {
      await emit(`No existe el agente \`@${targetAgentId}\`.\n\n${formatAgentsList(this.registry.list())}`);
      return { messages: emitted, reply: emitted.join('\n\n') };
    }

    // Zero-Gemini fast-path for pure weather/news queries (saves Gemini API quota for agentic turns)
    if (!targetAgentId && this.webSearch?.classifyZeroGeminiQuery) {
      const direct = this.webSearch.classifyZeroGeminiQuery(promptText);
      if (direct?.kind === 'weather') {
        try {
          const wx = await this.webSearch.fetchOpenMeteoWeather(direct.location);
          if (wx) {
            writeAuditLog('fastpath_weather', { source, ok: true, geminiCalls: 0 });
            this.agent.appendToHistory?.('user', `[Canal: ${source}] ${promptText}`);
            this.agent.appendToHistory?.('model', wx.answer);
            await emit(wx.answer);
            return { messages: emitted, reply: emitted.join('\n\n') };
          }
        } catch (err) {
          writeAuditLog('fastpath_weather_error', {
            source,
            error: err?.message || String(err),
            geminiCalls: 0,
          });
        }
      } else if (direct?.kind === 'news') {
        try {
          const news = await this.webSearch.fetchGoogleNews(direct.topic);
          if (news) {
            writeAuditLog('fastpath_news', { source, ok: true, geminiCalls: 0 });
            this.agent.appendToHistory?.('user', `[Canal: ${source}] ${promptText}`);
            this.agent.appendToHistory?.('model', news.answer);
            await emit(news.answer);
            return { messages: emitted, reply: emitted.join('\n\n') };
          }
        } catch (err) {
          writeAuditLog('fastpath_news_error', {
            source,
            error: err?.message || String(err),
            geminiCalls: 0,
          });
        }
      }
    }

    // Normal conversation with Gemini (tracked as active task with throttled progress updates)
    const taskId = ++this.taskSeq;
    const taskEntry = {
      id: taskId,
      source,
      summary: redactSecrets(promptText.slice(0, 80)),
      currentStep: 'analizando petición',
      startedAt: Date.now(),
    };
    this.activeTasks.set(taskId, taskEntry);

    let lastProgressSentAt = 0;
    const PROGRESS_MIN_ELAPSED_MS = 2500;
    const PROGRESS_COOLDOWN_MS = 6000;

    try {
      const reply = await this.agent.chat(promptText, {
        source,
        agentId: targetAgentId,
        toolContext: {
          notifyImage: (imagePath, caption) => this.notifyWhatsAppImage(imagePath, caption),
        },
        onToolStep: async ({ round, toolName, args }) => {
          const stepLabel = describeToolStep(toolName, args);
          taskEntry.currentStep = stepLabel;
          const now = Date.now();
          const elapsed = now - taskEntry.startedAt;
          if (
            onProgress &&
            (round >= 2 || elapsed >= PROGRESS_MIN_ELAPSED_MS) &&
            now - lastProgressSentAt >= PROGRESS_COOLDOWN_MS
          ) {
            lastProgressSentAt = now;
            await onProgress(`⚙️ *En curso (paso ${round}):* ${stepLabel}...`);
          }
        },
      });
      await emit(reply);
      return { messages: emitted, reply };
    } catch (err) {
      console.error('[Gemini error]', redactSecrets(err?.message || String(err)));
      writeAuditLog('gemini_error', { source, error: err?.message || String(err) });
      const errMsg = `Ocurrió un error al consultar a Gemini: ${redactSecrets(err?.message || 'Error desconocido')}`;
      await emit(errMsg);
      return { messages: emitted, reply: errMsg, error: true };
    } finally {
      this.activeTasks.delete(taskId);
    }
  }
}
