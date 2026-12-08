import fs from 'node:fs';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  jidNormalizedUser,
  makeCacheableSignalKeyStore,
  normalizeMessageContent,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import qrcode from 'qrcode-terminal';
import { config, validateRuntimeConfig } from './config.js';
import { PersonalAssistantCore } from './core.js';
import { startIpcServer } from './ipc-server.js';
import { redactSecrets, writeAuditLog } from './security.js';
import { formatForWhatsApp, shouldBypassDebounce } from './whatsapp-format.js';

const logger = pino({ level: process.env.LOG_LEVEL || 'error' });
const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
const TYPING_REFRESH_MS = 8000;

const sentMessageIds = new Set();
const MAX_TRACKED_IDS = 500;
const bootTimestampSec = Math.floor(Date.now() / 1000);
const debounceBuckets = new Map();

let core = null;
let ipcHandle = null;
let activeSock = null;
let cachedWaVersion = null;
let shuttingDown = false;

function getPairPhoneArg() {
  const idx = process.argv.indexOf('--pair');
  const raw =
    idx !== -1 && process.argv[idx + 1]
      ? process.argv[idx + 1]
      : process.env.WHATSAPP_PAIR_PHONE || '';
  return raw.replace(/\D/g, '');
}

async function getWaVersion() {
  if (cachedWaVersion) return cachedWaVersion;
  try {
    const waWeb = await fetchLatestWaWebVersion();
    if (Array.isArray(waWeb?.version) && waWeb.version.length === 3) {
      cachedWaVersion = waWeb.version;
      return cachedWaVersion;
    }
  } catch {
    // Fallback below
  }
  const latest = await fetchLatestBaileysVersion();
  cachedWaVersion = latest.version;
  return cachedWaVersion;
}

function trackSentId(id) {
  if (!id) return;
  sentMessageIds.add(id);
  if (sentMessageIds.size > MAX_TRACKED_IDS) {
    const oldest = sentMessageIds.values().next().value;
    sentMessageIds.delete(oldest);
  }
}

function extractMessageText(message) {
  const normalized = normalizeMessageContent(message);
  if (!normalized) return '';
  if (normalized.conversation) return normalized.conversation;
  if (normalized.extendedTextMessage?.text) return normalized.extendedTextMessage.text;
  return '';
}

function extractAudioMessage(message) {
  const normalized = normalizeMessageContent(message);
  return normalized?.audioMessage || null;
}

function splitForWhatsApp(text, maxLen = 3800) {
  const safe = redactSecrets(formatForWhatsApp(text || '')).trim();
  if (!safe) return [];
  const chunks = [];
  let remaining = safe;
  while (remaining.length > maxLen) {
    let splitIdx = remaining.lastIndexOf('\n', maxLen);
    if (splitIdx < maxLen * 0.5) splitIdx = maxLen;
    chunks.push(remaining.slice(0, splitIdx).trimEnd());
    remaining = remaining.slice(splitIdx).trimStart();
  }
  if (remaining.length > 0) chunks.push(remaining);
  return chunks;
}

async function sendBotImage(sock, jid, imagePath, caption = '') {
  if (!imagePath || !fs.existsSync(imagePath)) return;
  const safeCaption = redactSecrets(formatForWhatsApp(caption || '')).trim();
  const bodyCaption =
    safeCaption && !safeCaption.startsWith(config.botPrefix)
      ? `${config.botPrefix}${safeCaption}`
      : safeCaption || undefined;
  const sent = await sock.sendMessage(jid, {
    image: fs.readFileSync(imagePath),
    ...(bodyCaption ? { caption: bodyCaption.slice(0, 1000) } : {}),
  });
  trackSentId(sent?.key?.id);
}

async function sendBotReply(sock, jid, text) {
  const chunks = splitForWhatsApp(text);
  for (const chunk of chunks) {
    const body = chunk.startsWith(config.botPrefix)
      ? chunk
      : `${config.botPrefix}${chunk}`;
    const sent = await sock.sendMessage(jid, { text: body });
    trackSentId(sent?.key?.id);
  }
}

async function reactToMessage(sock, key, emoji) {
  if (!config.ackReactions || !key) return;
  try {
    await sock.sendMessage(key.remoteJid, {
      react: {
        text: emoji,
        key,
      },
    });
  } catch {
    // Non-fatal: reactions may not be supported in some edge cases
  }
}

function startTypingKeepalive(sock, jid) {
  let stopped = false;
  const sendComposing = () => {
    if (stopped) return;
    sock.sendPresenceUpdate('composing', jid).catch(() => {});
  };
  sendComposing();
  const interval = setInterval(sendComposing, TYPING_REFRESH_MS);
  interval.unref();

  return async () => {
    if (stopped) return;
    stopped = true;
    clearInterval(interval);
    await sock.sendPresenceUpdate('paused', jid).catch(() => {});
    // Return to unavailable so phone push notifications are not suppressed by Baileys
    await sock.sendPresenceUpdate('unavailable', jid).catch(() => {});
  };
}

async function handleWhatsAppText(sock, jid, text, { fromVoice = false, ackKey = null, batchedCount = 1 } = {}) {
  const startedAt = Date.now();
  const stopTyping = startTypingKeepalive(sock, jid);
  let ok = true;
  try {
    const result = await core.handleText(text, {
      source: 'whatsapp',
      fromVoice,
      onProgress: async (replyText) => {
        await sendBotReply(sock, jid, replyText);
      },
    });
    ok = !result?.error;
    await reactToMessage(sock, ackKey, ok ? '✅' : '❌');
  } catch (err) {
    ok = false;
    await reactToMessage(sock, ackKey, '❌');
    throw err;
  } finally {
    await stopTyping();
    writeAuditLog('whatsapp_out', {
      type: fromVoice ? 'voice' : 'text',
      batchedCount,
      ok,
      durationMs: Date.now() - startedAt,
    });
  }
}

async function handleWhatsAppAudio(sock, jid, msg, audioMsg) {
  const startedAt = Date.now();
  const stopTyping = startTypingKeepalive(sock, jid);
  let ok = false;
  try {
    const fileLength = Number(audioMsg.fileLength || 0);
    if (fileLength > MAX_AUDIO_BYTES) {
      await sendBotReply(
        sock,
        jid,
        'La nota de voz es demasiado grande (máximo 15 MB). Intenta enviar un audio más corto.'
      );
      await reactToMessage(sock, msg.key, '❌');
      return;
    }

    const audioBuffer = await downloadMediaMessage(
      msg,
      'buffer',
      {},
      { logger, reuploadRequest: sock.updateMediaMessage }
    );

    if (!audioBuffer || audioBuffer.length === 0) {
      await sendBotReply(sock, jid, 'No pude descargar la nota de voz. Inténtalo de nuevo.');
      await reactToMessage(sock, msg.key, '❌');
      return;
    }
    if (audioBuffer.length > MAX_AUDIO_BYTES) {
      await sendBotReply(
        sock,
        jid,
        'La nota de voz supera el límite de 15 MB. Intenta enviar un audio más corto.'
      );
      await reactToMessage(sock, msg.key, '❌');
      return;
    }

    const transcript = await core.agent.transcribeAudio(audioBuffer, audioMsg.mimetype);
    writeAuditLog('voice_note_transcribed', {
      seconds: Number(audioMsg.seconds || 0),
      bytes: audioBuffer.length,
      hasTranscript: Boolean(transcript),
    });

    if (!transcript) {
      await sendBotReply(
        sock,
        jid,
        'No pude entender la nota de voz. Intenta grabarla de nuevo o escribirlo.'
      );
      await reactToMessage(sock, msg.key, '❌');
      return;
    }

    await sendBotReply(sock, jid, `🎙️ _"${transcript}"_`);
    const result = await core.handleText(transcript, {
      source: 'whatsapp',
      fromVoice: true,
      onProgress: async (replyText) => {
        await sendBotReply(sock, jid, replyText);
      },
    });
    ok = !result?.error;
    await reactToMessage(sock, msg.key, ok ? '✅' : '❌');
  } catch (err) {
    console.error('[Voice error]', redactSecrets(err?.message || String(err)));
    writeAuditLog('voice_error', { error: err?.message || String(err) });
    await reactToMessage(sock, msg.key, '❌');
    await sendBotReply(
      sock,
      jid,
      `Ocurrió un error al procesar la nota de voz: ${redactSecrets(err?.message || 'Error desconocido')}`
    );
  } finally {
    await stopTyping();
    writeAuditLog('whatsapp_out', {
      type: 'voice',
      ok,
      durationMs: Date.now() - startedAt,
    });
  }
}

function enqueueTextTurn(sock, targetJid, combinedText, lastKey, batchedCount = 1) {
  core
    .enqueue(() =>
      handleWhatsAppText(sock, targetJid, combinedText, {
        fromVoice: false,
        ackKey: lastKey,
        batchedCount,
      })
    )
    .catch(async (err) => {
      const msg = redactSecrets(err?.message || String(err));
      console.error('[Queue error]', msg);
      writeAuditLog('queue_error', { source: 'whatsapp', error: msg });
      await reactToMessage(sock, lastKey, '❌');
      await sendBotReply(sock, targetJid, `Ocurrió un error procesando el mensaje: ${msg}`).catch(
        () => {}
      );
    });
}

function scheduleDebouncedText(sock, targetJid, text, msgKey) {
  const existing = debounceBuckets.get(targetJid);
  if (existing) {
    clearTimeout(existing.timer);
    existing.texts.push(text);
    existing.lastKey = msgKey;
  }

  const bucket = existing || {
    texts: [text],
    lastKey: msgKey,
    timer: null,
  };

  bucket.timer = setTimeout(() => {
    debounceBuckets.delete(targetJid);
    const combined = bucket.texts.join('\n');
    writeAuditLog('whatsapp_in', { type: 'text', batchedCount: bucket.texts.length });
    enqueueTextTurn(sock, targetJid, combined, bucket.lastKey, bucket.texts.length);
  }, config.whatsappDebounceMs);
  bucket.timer.unref();

  debounceBuckets.set(targetJid, bucket);
}

function flushPendingDebounce(sock, targetJid) {
  const existing = debounceBuckets.get(targetJid);
  if (!existing) return;
  clearTimeout(existing.timer);
  debounceBuckets.delete(targetJid);
  const combined = existing.texts.join('\n');
  writeAuditLog('whatsapp_in', { type: 'text', batchedCount: existing.texts.length });
  enqueueTextTurn(sock, targetJid, combined, existing.lastKey, existing.texts.length);
}

function getAllowedJids(sock) {
  const allowed = new Set();
  if (sock.user?.id) {
    allowed.add(jidNormalizedUser(sock.user.id));
  }
  if (sock.user?.lid) {
    allowed.add(jidNormalizedUser(sock.user.lid));
  }
  for (const num of config.extraAllowedNumbers) {
    allowed.add(`${num}@s.whatsapp.net`);
  }
  return allowed;
}

function isAuthorizedSelfMessage(sock, msg) {
  const remoteJid = msg.key?.remoteJid || '';
  const remoteJidAlt = msg.key?.remoteJidAlt || '';

  // Never allow groups, broadcasts, status, or newsletters
  if (
    !remoteJid ||
    remoteJid.endsWith('@g.us') ||
    remoteJid.endsWith('@broadcast') ||
    remoteJid.endsWith('@newsletter') ||
    remoteJid === 'status@broadcast'
  ) {
    return false;
  }

  const allowed = getAllowedJids(sock);
  if (allowed.size === 0) return false;

  const normalizedRemote = jidNormalizedUser(remoteJid);
  const normalizedAlt = remoteJidAlt ? jidNormalizedUser(remoteJidAlt) : '';

  const isAllowedChat =
    allowed.has(normalizedRemote) || (normalizedAlt && allowed.has(normalizedAlt));
  if (!isAllowedChat) return false;

  const myOwnJids = new Set();
  if (sock.user?.id) myOwnJids.add(jidNormalizedUser(sock.user.id));
  if (sock.user?.lid) myOwnJids.add(jidNormalizedUser(sock.user.lid));

  const isSelfChat =
    myOwnJids.has(normalizedRemote) || (normalizedAlt && myOwnJids.has(normalizedAlt));

  if (isSelfChat) {
    return Boolean(msg.key.fromMe);
  }
  return !msg.key.fromMe;
}

async function connectWhatsApp() {
  const { state, saveCreds } = await useMultiFileAuthState(config.authDir);
  const version = await getWaVersion();
  const pairPhone = getPairPhoneArg();
  let pairingCodeRequested = false;

  const sock = makeWASocket({
    version,
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, logger),
    },
    logger,
    browser: Browsers.ubuntu('Chrome'),
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });

  activeSock = sock;
  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      if (pairPhone && !state.creds.registered) {
        if (!pairingCodeRequested) {
          pairingCodeRequested = true;
          sock
            .requestPairingCode(pairPhone)
            .then((code) => {
              const formatted = code.match(/.{1,4}/g)?.join('-') || code;
              console.log(`\n🔑 Código de vinculación para +${pairPhone}: ${formatted}`);
              console.log(
                '   WhatsApp -> Dispositivos vinculados -> Vincular un dispositivo -> Vincular con el número de teléfono\n'
              );
            })
            .catch((err) => {
              pairingCodeRequested = false;
              console.error(
                '❌ Error al solicitar código de vinculación:',
                redactSecrets(err?.message || String(err))
              );
            });
        }
      } else {
        console.log('\n📱 Escanea este código QR desde WhatsApp:');
        console.log('   WhatsApp -> Dispositivos vinculados -> Vincular un dispositivo\n');
        qrcode.generate(qr, { small: true });
      }
    }

    if (connection === 'open') {
      const me = sock.user?.id ? jidNormalizedUser(sock.user.id) : 'desconocido';
      core.setWhatsAppStatus({ connected: true, user: me });
      if (sock.user?.id) {
        const selfJid = jidNormalizedUser(sock.user.id);
        core.setNotifier(async (text) => {
          await sendBotReply(sock, selfJid, text);
        });
        core.setImageNotifier(async (imagePath, caption) => {
          await sendBotImage(sock, selfJid, imagePath, caption);
        });
      }
      sock.sendPresenceUpdate('unavailable').catch(() => {});
      console.log(`\n✅ Conectado a WhatsApp como ${me}`);
      console.log('💬 Abre el chat contigo mismo ("Tú") en WhatsApp y escribe /ayuda para empezar.\n');
      writeAuditLog('whatsapp_connected', { user: me });
    }

    if (connection === 'close') {
      core.setWhatsAppStatus({ connected: false });
      core.setNotifier(null);
      core.setImageNotifier(null);
      if (shuttingDown) return;

      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const errorMsg = lastDisconnect?.error?.message || '';
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
      const isRestartRequired = statusCode === DisconnectReason.restartRequired;
      const delayMs = isRestartRequired ? 500 : 3000;

      console.warn(
        `⚠️  Conexión cerrada (código: ${statusCode ?? 'desconocido'}${
          errorMsg ? `, ${errorMsg}` : ''
        }). ${shouldReconnect ? `Reconectando en ${delayMs / 1000}s...` : 'Sesión cerrada.'}`
      );
      writeAuditLog('whatsapp_disconnected', { statusCode, errorMsg, shouldReconnect });

      if (shouldReconnect) {
        setTimeout(() => {
          if (shuttingDown) return;
          connectWhatsApp().catch((err) => {
            console.error('Error al reconectar:', redactSecrets(err?.message || String(err)));
          });
        }, delayMs);
      } else {
        console.error(
          '❌ La sesión de WhatsApp fue cerrada. Borra la carpeta data/auth_info y vuelve a ejecutar para escanear un nuevo QR.'
        );
      }
    }
  });

  sock.ev.on('messages.upsert', (upsert) => {
    if (upsert.type !== 'notify') return;

    for (const msg of upsert.messages) {
      if (!msg.message || !msg.key) continue;

      // Loop prevention layer 1: ignore messages we sent
      if (sentMessageIds.has(msg.key.id)) continue;

      // Ignore old messages before bot boot
      const ts = Number(msg.messageTimestamp || 0);
      if (ts > 0 && ts < bootTimestampSec - 5) continue;

      // Only process self-chat (or explicitly configured extra numbers)
      if (!isAuthorizedSelfMessage(sock, msg)) continue;

      const targetJid = msg.key.remoteJid;
      const text = extractMessageText(msg.message).trim();
      if (text) {
        // Loop prevention layer 2: ignore any message starting with bot prefix
        if (text.startsWith(config.botPrefix)) continue;

        // Immediate receipt feedback
        void reactToMessage(sock, msg.key, '👀');

        if (shouldBypassDebounce(text) || config.whatsappDebounceMs <= 0) {
          flushPendingDebounce(sock, targetJid);
          writeAuditLog('whatsapp_in', { type: 'text', batchedCount: 1 });
          enqueueTextTurn(sock, targetJid, text, msg.key, 1);
        } else {
          scheduleDebouncedText(sock, targetJid, text, msg.key);
        }
        continue;
      }

      const audioMsg = extractAudioMessage(msg.message);
      if (audioMsg) {
        void reactToMessage(sock, msg.key, '👀');
        flushPendingDebounce(sock, targetJid);
        writeAuditLog('whatsapp_in', { type: 'voice', batchedCount: 1 });
        core
          .enqueue(() => handleWhatsAppAudio(sock, targetJid, msg, audioMsg))
          .catch(async (err) => {
            const errText = redactSecrets(err?.message || String(err));
            console.error('[Queue error]', errText);
            writeAuditLog('queue_error', { source: 'whatsapp_voice', error: errText });
            await reactToMessage(sock, msg.key, '❌');
            await sendBotReply(
              sock,
              targetJid,
              `Ocurrió un error procesando la nota de voz: ${errText}`
            ).catch(() => {});
          });
      }
    }
  });
}

async function startDaemon() {
  const configErrors = validateRuntimeConfig();
  if (configErrors.length > 0) {
    console.error('❌ Error de configuración:');
    for (const err of configErrors) {
      console.error(`   - ${err}`);
    }
    console.error(
      '\nExporta la variable antes de arrancar (ej: export GEMINI_API="tu_api_key") o créala en un archivo .env.'
    );
    process.exit(1);
  }

  if (!config.rootPassword) {
    console.warn(
      '⚠️  Aviso: LOGIN_ASISTENTE no está definida. Los comandos de solo lectura funcionarán, pero los comandos con sudo fallarán hasta definirla.'
    );
  }

  fs.mkdirSync(config.authDir, { recursive: true, mode: 0o700 });
  core = new PersonalAssistantCore();

  ipcHandle = await startIpcServer(core, config.socketPath);
  console.log(`🔌 Socket local listo en ${ipcHandle.socketPath} (uso desde CLI y agy)`);
  writeAuditLog('ipc_started', { socketPath: ipcHandle.socketPath });

  await connectWhatsApp();

  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const bucket of debounceBuckets.values()) {
      clearTimeout(bucket.timer);
    }
    debounceBuckets.clear();
    console.log('\n🛑 Deteniendo asistente...');
    writeAuditLog('bot_shutdown', {});
    try {
      activeSock?.end(undefined);
    } catch {
      // ignore
    }
    try {
      await ipcHandle?.close();
    } catch {
      // ignore
    }
    process.exit(0);
  };

  process.removeAllListeners('SIGINT');
  process.removeAllListeners('SIGTERM');
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

startDaemon().catch((err) => {
  console.error('❌ Error fatal al iniciar el asistente:', redactSecrets(err?.message || String(err)));
  process.exit(1);
});
