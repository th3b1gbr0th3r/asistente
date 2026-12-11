import fs from 'node:fs';
import path from 'node:path';
import { Type } from '@google/genai';
import { config } from '../config.js';
import { redactSecrets, writeAuditLog } from '../security.js';

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function slugifyTitle(title, maxLen = 48) {
  const clean = String(title || 'post')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return (clean || 'post').slice(0, maxLen).replace(/-+$/g, '') || 'post';
}

function parseFrontmatter(markdown) {
  const match = String(markdown || '').match(/^---\n([\s\S]*?)\n---/);
  if (!match) return {};
  const meta = {};
  for (const line of match[1].split('\n')) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const rawVal = line.slice(idx + 1).trim();
    meta[key] = rawVal.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
  }
  return meta;
}

function yamlQuote(value) {
  const safe = redactSecrets(String(value ?? '')).replace(/\r?\n/g, ' ').replace(/"/g, '\\"').trim();
  return `"${safe}"`;
}

export function listArchivedPosts(postsDir = config.marketingPostsDir) {
  if (!fs.existsSync(postsDir)) return [];
  const files = fs
    .readdirSync(postsDir)
    .filter((f) => /^POST-\d{3}-.*\.md$/i.test(f))
    .sort();

  const records = [];
  for (const file of files) {
    const filePath = path.join(postsDir, file);
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      const meta = parseFrontmatter(content);
      const numMatch = file.match(/^POST-(\d{3})-/i);
      const number = Number.parseInt(meta.number || numMatch?.[1] || '0', 10);
      records.push({
        number,
        postId: meta.id || `POST-${String(number).padStart(3, '0')}`,
        draftId: meta.draft_id || '',
        date: meta.date || '',
        channel: meta.channel || 'linkedin',
        format: meta.format || 'texto',
        title: meta.title || file.replace(/\.md$/i, ''),
        postUrl: meta.post_url || '',
        fileName: file,
        filePath,
      });
    } catch {
      // skip unreadable file
    }
  }

  records.sort((a, b) => a.number - b.number);
  return records;
}

export function getNextPostNumber(postsDir = config.marketingPostsDir) {
  const existing = listArchivedPosts(postsDir);
  if (existing.length === 0) return 1;
  return Math.max(...existing.map((r) => r.number || 0)) + 1;
}

export function rebuildPostsIndex(postsDir = config.marketingPostsDir) {
  ensureDir(postsDir);
  const records = listArchivedPosts(postsDir);
  const rows =
    records.length > 0
      ? records
          .map((r) => {
            const safeTitle = r.title.replace(/\|/g, '/');
            const linkCell = r.postUrl ? `[Ver post](${r.postUrl})` : '—';
            const fileCell = `[${r.postId}](./${r.fileName})`;
            return `| ${r.postId} | ${r.date || '—'} | ${safeTitle} | ${r.format} | \`${r.draftId || '—'}\` | ${linkCell} | ${fileCell} |`;
          })
          .join('\n')
      : '| — | — | *(Aún no hay publicaciones archivadas)* | — | — | — | — |';

  const md = [
    '# Archivo Numerado de Publicaciones (@marketing)',
    '',
    'Base de conocimiento viva gestionada automáticamente por `@marketing` al finalizar cada publicación. Cada entrada documenta la estrategia, cómo se produjo el contenido (copy + piezas visuales/vídeo) y qué aprendizajes reutilizar en futuras publicaciones.',
    '',
    'Ver también el manual operativo y plantillas en [PLAYBOOK.md](../PLAYBOOK.md).',
    '',
    '| ID | Fecha | Título | Formato | Draft | Publicación | Ficha reutilizable |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    rows,
    '',
  ].join('\n');

  const indexPath = path.join(postsDir, 'INDEX.md');
  fs.writeFileSync(indexPath, md, 'utf8');
  return indexPath;
}

export function archivePublishedPost(
  {
    draftId = '',
    title = 'Publicación',
    text = '',
    postUrl = '',
    postUrn = '',
    publishedAt = new Date().toISOString(),
    visibility = 'PUBLIC',
    channel = 'linkedin',
    format = 'texto',
    mediaSummary = '',
    strategy = '',
    creationProcess = '',
    learnings = '',
  },
  postsDir = config.marketingPostsDir
) {
  ensureDir(postsDir);
  const existing = listArchivedPosts(postsDir);
  if (draftId) {
    const already = existing.find((r) => r.draftId && r.draftId === draftId);
    if (already) {
      rebuildPostsIndex(postsDir);
      return {
        alreadyArchived: true,
        ...already,
        indexPath: path.join(postsDir, 'INDEX.md'),
      };
    }
  }

  const number = getNextPostNumber(postsDir);
  const padded = String(number).padStart(3, '0');
  const postId = `POST-${padded}`;
  const safeTitle = redactSecrets(String(title || 'Publicación').trim());
  const safeText = redactSecrets(String(text || '').trim());
  const safeUrl = redactSecrets(String(postUrl || '').trim());
  const safeUrn = redactSecrets(String(postUrn || '').trim());
  const dateOnly = String(publishedAt || new Date().toISOString()).slice(0, 10);
  const slug = slugifyTitle(safeTitle);
  const fileName = `${postId}-${slug}.md`;
  const filePath = path.join(postsDir, fileName);

  const defaultStrategy =
    strategy ||
    'Publicación orientada a generar autoridad técnica y conversación orgánica con gancho inicial claro, estructura escaneable y llamada a la conversación.';
  const defaultProcess =
    creationProcess ||
    [
      '1. Definición de ángulo, gancho y validación de límite (< 3.000 caracteres).',
      `2. Preparación de pieza visual/media (${format}${mediaSummary ? `: ${mediaSummary}` : ''}).`,
      '3. Creación de borrador en `@linkedin` (`data/linkedin_drafts/`), revisión previa y confirmación escrita (`aprobar <ID>`).',
      '4. Publicación vía API REST oficial de LinkedIn, entrega de enlace directo y archivado automático por `@marketing`.',
    ].join('\n');
  const defaultLearnings =
    learnings ||
    '- Pendiente de anotar métricas (impresiones, comentarios, contactos) y aprendizajes con `marketing_update_post_notes`.';

  const markdown = [
    '---',
    `id: ${yamlQuote(postId)}`,
    `number: ${number}`,
    `date: ${yamlQuote(dateOnly)}`,
    `published_at: ${yamlQuote(publishedAt)}`,
    `channel: ${yamlQuote(channel)}`,
    `visibility: ${yamlQuote(visibility)}`,
    `draft_id: ${yamlQuote(draftId)}`,
    `format: ${yamlQuote(format)}`,
    `title: ${yamlQuote(safeTitle)}`,
    `post_urn: ${yamlQuote(safeUrn)}`,
    `post_url: ${yamlQuote(safeUrl)}`,
    `text_length: ${safeText.length}`,
    '---',
    '',
    `# ${postId} · ${safeTitle}`,
    '',
    `- **Fecha:** ${dateOnly}`,
    `- **Canal / Visibilidad:** ${channel} (${visibility})`,
    `- **Formato:** ${format}`,
    `- **Draft ID:** \`${draftId || 'N/A'}\``,
    safeUrl ? `- **Enlace publicado:** ${safeUrl}` : '- **Enlace publicado:** *(no disponible)*',
    mediaSummary ? `- **Piezas adjuntas:** ${redactSecrets(mediaSummary)}` : '',
    '',
    '## Estrategia y ángulo',
    '',
    redactSecrets(defaultStrategy),
    '',
    '## Cómo se creó este post (receta reutilizable)',
    '',
    redactSecrets(defaultProcess),
    '',
    '## Texto publicado',
    '',
    '```text',
    safeText,
    '```',
    '',
    '## Aprendizajes y notas reutilizables',
    '',
    redactSecrets(defaultLearnings),
    '',
  ]
    .filter((line) => line !== undefined)
    .join('\n');

  fs.writeFileSync(filePath, markdown, 'utf8');
  const indexPath = rebuildPostsIndex(postsDir);

  writeAuditLog('marketing_post_archived', {
    postId,
    draftId: draftId || undefined,
    format,
    fileName,
  });

  return {
    alreadyArchived: false,
    number,
    postId,
    draftId,
    date: dateOnly,
    title: safeTitle,
    format,
    postUrl: safeUrl,
    fileName,
    filePath,
    indexPath,
  };
}

export function readArchivedPost(query, postsDir = config.marketingPostsDir) {
  const posts = listArchivedPosts(postsDir);
  const raw = String(query || '').trim().toUpperCase();
  const num = Number.parseInt(raw.replace(/^POST-/, ''), 10);
  const found = posts.find(
    (p) =>
      p.postId.toUpperCase() === raw ||
      p.draftId.toUpperCase() === raw ||
      (Number.isFinite(num) && p.number === num)
  );
  if (!found) return null;
  return {
    ...found,
    content: fs.readFileSync(found.filePath, 'utf8'),
  };
}

export function appendPostLearnings(query, { strategy, creationProcess, learnings }, postsDir = config.marketingPostsDir) {
  const record = readArchivedPost(query, postsDir);
  if (!record) return null;

  let updated = record.content;
  const replaceSection = (heading, newBody) => {
    if (!newBody) return;
    const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(${escaped}\\n\\n)([\\s\\S]*?)(?=\\n## |$)`);
    if (regex.test(updated)) {
      updated = updated.replace(regex, `$1${redactSecrets(String(newBody).trim())}\n`);
    } else {
      updated = `${updated.trimEnd()}\n\n${heading}\n\n${redactSecrets(String(newBody).trim())}\n`;
    }
  };

  replaceSection('## Estrategia y ángulo', strategy);
  replaceSection('## Cómo se creó este post (receta reutilizable)', creationProcess);
  replaceSection('## Aprendizajes y notas reutilizables', learnings);

  fs.writeFileSync(record.filePath, updated, 'utf8');
  writeAuditLog('marketing_post_updated', { postId: record.postId });
  return { ...record, content: updated };
}

export function loadMarketingPlaybook(playbookPath = config.marketingPlaybookPath) {
  if (!fs.existsSync(playbookPath)) return null;
  return fs.readFileSync(playbookPath, 'utf8');
}

export function createMarketingAgent({
  postsDir = config.marketingPostsDir,
  playbookPath = config.marketingPlaybookPath,
} = {}) {
  return {
    id: 'marketing',
    name: 'Marketing y Archivo de Contenido',
    description:
      'Responsable de la narrativa, estrategia de contenidos, archivo numerado de publicaciones (POST-NNN) y reutilización de conocimiento/plantillas para generar nuevos posts y vídeos.',
    capabilities: [
      'Consulta y gestión del archivo numerado de publicaciones en docs/marketing/posts/ (POST-001, POST-002, ...)',
      'Reutilización de recetas de copy, GIFs animados y vídeos MP4 narrados documentados en docs/marketing/PLAYBOOK.md',
      'Registro automático tras cada publicación en LinkedIn y enriquecimiento con aprendizajes y resultados',
    ],

    getSystemInstruction() {
      return [
        'Eres el agente especialista `@marketing`, responsable del flujo de contenidos, storytelling, piezas visuales/vídeo y del archivo numerado de publicaciones en `docs/marketing/posts/`.',
        '- ANTES DE CREAR UN NUEVO POST: consulta siempre `marketing_get_playbook` y `marketing_list_posts` (y lee las fichas más relevantes con `marketing_read_post`) para reutilizar estructuras ganadoras, tono, aprendizajes previos y no repetir temas sin enfoque nuevo.',
        '- AUTENTICIDAD Y TONO DEVOPS: escribe en primera persona honesta cuando sean casos reales propios ayudando a clientes/amigos (sin inventar cifras ni fingir ser una gran consultora), con lenguaje 100 % DevOps (evitar jerga corporativa como «remediación/remediation»; usar «parcheo automático / auto-patching»), sin emojis innecesarios, evitando paréntesis en la línea 1 del gancho, lista `→` escaneable y cierre positivo, humano y pro-ingeniería.',
        '- COHERENCIA ESTRICTA DE IDIOMA (1 POST = 1 IDIOMA): si el vídeo es en inglés, el texto del post y el enlace al artículo deben ser 100 % en inglés; si el vídeo es en español, todo en español. PROHIBIDO mezclar vídeo en inglés con texto en español y PROHIBIDO doblar el texto en dos idiomas dentro del mismo post de LinkedIn.',
        '- PUERTA ESTRICTA DEV → PRD: GitHub Pages (`JGR Tech Lab`) y la vista previa del borrador son el entorno `DEV` donde se valida todo antes de pasar a `PRD` (LinkedIn). Si ocurre un error en producción, PROHIBIDO republicar automáticamente en `PUBLIC`: se corrige y verifica en local/`DEV` y se espera una nueva confirmación escrita del usuario.',
        '- PIPELINE DE ARQUITECTURAS (`@sysadmin` → `@marketing` → GitHub Pages `DEV` → `@linkedin` `PRD`): cuando el usuario comparta un repositorio de una arquitectura real creada por él, apóyate primero en el análisis técnico saneado de `@sysadmin`, publica primero el artículo en GitHub Pages (`DEV`), valida con el usuario y solo después prepara y propone el borrador en `@linkedin`.',
        '- ARCHIVO Y APRENDIZAJES OBLIGATORIOS: al finalizar cualquier publicación en `@linkedin`, el sistema archiva automáticamente el post con numeración correlativa (`POST-001`, `POST-002`, ...) en `docs/marketing/posts/` y actualiza `INDEX.md`. Documenta siempre cada incidente, corrección o aprendizaje permanente en `docs/marketing/APRENDIZAJES.md` y en `marketing_update_post_notes`.',
        '- NUNCA publiques directamente sin pasar por el flujo de borrador y confirmación escrita de `@linkedin`, ni expongas secretos, datos privados ni `/home/jgonzalezr/molins`.',
      ].join('\n');
    },

    functionDeclarations: [
      {
        name: 'marketing_list_posts',
        description:
          'Lista todas las publicaciones numeradas archivadas en el repo (docs/marketing/posts/POST-NNN-*.md) con fecha, formato, título y enlace.',
        parameters: { type: Type.OBJECT, properties: {}, required: [] },
      },
      {
        name: 'marketing_read_post',
        description:
          'Lee la ficha completa de una publicación numerada (ej. POST-001, 2 o su draft_id) incluyendo estrategia, cómo se creó, texto y aprendizajes.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            post_id: {
              type: Type.STRING,
              description: 'ID numerado (ej. POST-001), número (ej. 1) o draft_id (ej. LI-2D20).',
            },
          },
          required: ['post_id'],
        },
      },
      {
        name: 'marketing_get_playbook',
        description:
          'Lee el playbook de marketing del repo (docs/marketing/PLAYBOOK.md) con fórmulas probadas de copy, GIFs animados y vídeos MP4 narrados.',
        parameters: { type: Type.OBJECT, properties: {}, required: [] },
      },
      {
        name: 'marketing_update_post_notes',
        description:
          'Actualiza la estrategia, la receta de creación o los aprendizajes reutilizables de un post archivado (POST-NNN).',
        parameters: {
          type: Type.OBJECT,
          properties: {
            post_id: {
              type: Type.STRING,
              description: 'ID numerado del post (ej. POST-003).',
            },
            strategy: {
              type: Type.STRING,
              description: 'Opcional: estrategia y ángulo de marketing.',
            },
            creation_process: {
              type: Type.STRING,
              description: 'Opcional: pasos exactos de cómo se creó el post y su pieza visual/vídeo.',
            },
            learnings: {
              type: Type.STRING,
              description: 'Opcional: aprendizajes, feedback y métricas reutilizables.',
            },
          },
          required: ['post_id'],
        },
      },
    ],

    async handleToolCall(call) {
      const name = call.name;
      const args = call.args || {};

      if (name === 'marketing_list_posts') {
        const posts = listArchivedPosts(postsDir);
        return {
          status: 'ok',
          count: posts.length,
          next_post_id: `POST-${String(getNextPostNumber(postsDir)).padStart(3, '0')}`,
          posts,
        };
      }

      if (name === 'marketing_read_post') {
        const rec = readArchivedPost(args.post_id, postsDir);
        if (!rec) {
          return {
            status: 'error',
            error: `No encontré ninguna publicación archivada con ID "${args.post_id}".`,
          };
        }
        return {
          status: 'ok',
          post_id: rec.postId,
          title: rec.title,
          file_path: rec.filePath,
          content: rec.content,
        };
      }

      if (name === 'marketing_get_playbook') {
        const content = loadMarketingPlaybook(playbookPath);
        if (!content) {
          return {
            status: 'error',
            error: `No existe todavía el playbook en ${playbookPath}.`,
          };
        }
        return {
          status: 'ok',
          path: playbookPath,
          content,
        };
      }

      if (name === 'marketing_update_post_notes') {
        const updated = appendPostLearnings(
          args.post_id,
          {
            strategy: args.strategy,
            creationProcess: args.creation_process,
            learnings: args.learnings,
          },
          postsDir
        );
        if (!updated) {
          return {
            status: 'error',
            error: `No encontré ninguna publicación archivada con ID "${args.post_id}".`,
          };
        }
        return {
          status: 'ok',
          post_id: updated.postId,
          file_path: updated.filePath,
        };
      }

      return null;
    },
  };
}

export const marketingAgent = createMarketingAgent();
