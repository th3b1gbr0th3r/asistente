import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { redactSecrets } from './security.js';

const execFileAsync = promisify(execFile);

const WIDTH = 1200;
const HEIGHT = 675;

const PALETTES = {
  blue: { border: '#38bdf8', bg: '#0c233a', pill: '#0284c7', text: '#e0f2fe' },
  indigo: { border: '#818cf8', bg: '#1a1f4a', pill: '#4f46e5', text: '#e0e7ff' },
  emerald: { border: '#34d399', bg: '#0b2e26', pill: '#059669', text: '#d1fae5' },
  amber: { border: '#fbbf24', bg: '#31230c', pill: '#d97706', text: '#fef3c7' },
  violet: { border: '#a78bfa', bg: '#251847', pill: '#7c3aed', text: '#ede9fe' },
  rose: { border: '#fb7185', bg: '#351422', pill: '#e11d48', text: '#ffe4e6' },
};

const PALETTE_ORDER = ['blue', 'indigo', 'emerald', 'amber', 'violet', 'rose'];

function escapeXml(str) {
  return redactSecrets(String(str || ''))
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapText(text, maxCharsPerLine, maxLines = 2) {
  const clean = redactSecrets(String(text || '').replace(/\s+/g, ' ').trim());
  if (!clean) return [];
  const words = clean.split(' ');
  const lines = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxCharsPerLine) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word.length > maxCharsPerLine ? `${word.slice(0, maxCharsPerLine - 1)}…` : word;
      if (lines.length === maxLines) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length + 2) {
    const last = lines[maxLines - 1];
    if (!last.endsWith('…')) {
      lines[maxLines - 1] =
        last.length >= maxCharsPerLine
          ? `${last.slice(0, maxCharsPerLine - 1)}…`
          : `${last}…`;
    }
  }
  return lines;
}

/**
 * Builds a clean, executive dark-mode 1200x675 SVG architecture diagram
 * suitable for technical LinkedIn posts.
 */
export function buildArchitectureSvg({
  title = 'Arquitectura Técnica',
  subtitle = '',
  layers = [],
  footer = 'Arquitectura · Seguridad · Escalabilidad',
} = {}) {
  const safeLayers = (Array.isArray(layers) ? layers : [])
    .filter((l) => l && Array.isArray(l.nodes) && l.nodes.length > 0)
    .slice(0, 4);

  const normalizedLayers =
    safeLayers.length > 0
      ? safeLayers
      : [
          {
            name: 'Entrada',
            color: 'blue',
            nodes: [{ title: 'Clientes / API', detail: 'Capa de acceso' }],
          },
          {
            name: 'Orquestación',
            color: 'indigo',
            nodes: [{ title: 'Motor de Agentes', detail: 'Planificación y control' }],
          },
          {
            name: 'Ejecución',
            color: 'emerald',
            nodes: [{ title: 'Herramientas y Datos', detail: 'Aislamiento y auditoría' }],
          },
        ];

  const headerHeight = subtitle ? 116 : 92;
  const footerHeight = 46;
  const contentTop = headerHeight + 8;
  const contentBottom = HEIGHT - footerHeight - 14;
  const availableH = contentBottom - contentTop;
  const gapY = 24;
  const layerCount = normalizedLayers.length;
  const layerH = Math.floor((availableH - gapY * (layerCount - 1)) / layerCount);

  const marginX = 44;
  const contentW = WIDTH - marginX * 2;
  const labelW = 176;
  const nodesAreaX = marginX + labelW + 18;
  const nodesAreaW = contentW - labelW - 34;

  const svgParts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">`,
    '  <defs>',
    '    <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">',
    '      <stop offset="0%" stop-color="#090f1d"/>',
    '      <stop offset="100%" stop-color="#111c33"/>',
    '    </linearGradient>',
    '    <marker id="arrow" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">',
    '      <path d="M 0 1 L 10 5 L 0 9 z" fill="#64748b"/>',
    '    </marker>',
    '  </defs>',
    `  <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#bgGrad)"/>`,
    `  <rect x="16" y="16" width="${WIDTH - 32}" height="${HEIGHT - 32}" rx="18" fill="none" stroke="#1e293b" stroke-width="2"/>`,
    `  <rect x="${marginX}" y="34" width="6" height="${subtitle ? 58 : 36}" rx="3" fill="#38bdf8"/>`,
    `  <text x="${marginX + 20}" y="64" fill="#f8fafc" font-family="DejaVu Sans, Arial, sans-serif" font-size="28" font-weight="bold">${escapeXml(
      wrapText(title, 62, 1)[0] || 'Arquitectura Técnica'
    )}</text>`,
  ];

  if (subtitle) {
    svgParts.push(
      `  <text x="${marginX + 20}" y="92" fill="#94a3b8" font-family="DejaVu Sans, Arial, sans-serif" font-size="15.5">${escapeXml(
        wrapText(subtitle, 108, 1)[0] || ''
      )}</text>`
    );
  }

  normalizedLayers.forEach((layer, idx) => {
    const y = contentTop + idx * (layerH + gapY);
    const colorKey =
      PALETTES[String(layer.color || '').toLowerCase()]
        ? String(layer.color).toLowerCase()
        : PALETTE_ORDER[idx % PALETTE_ORDER.length];
    const pal = PALETTES[colorKey];

    // Layer container
    svgParts.push(
      `  <rect x="${marginX}" y="${y}" width="${contentW}" height="${layerH}" rx="14" fill="#0f172a" fill-opacity="0.85" stroke="#1e293b" stroke-width="1.5"/>`
    );

    // Layer badge on the left
    const pillH = Math.min(44, layerH - 20);
    const pillY = y + Math.floor((layerH - pillH) / 2);
    svgParts.push(
      `  <rect x="${marginX + 14}" y="${pillY}" width="${labelW - 14}" height="${pillH}" rx="10" fill="${pal.pill}" fill-opacity="0.22" stroke="${pal.border}" stroke-width="1.5"/>`
    );
    const labelLines = wrapText(layer.name || `Capa ${idx + 1}`, 17, 2);
    const labelStartY =
      labelLines.length === 1 ? pillY + Math.floor(pillH / 2) + 5 : pillY + Math.floor(pillH / 2) - 3;
    labelLines.forEach((line, li) => {
      svgParts.push(
        `  <text x="${marginX + 14 + Math.floor((labelW - 14) / 2)}" y="${
          labelStartY + li * 16
        }" text-anchor="middle" fill="${pal.text}" font-family="DejaVu Sans, Arial, sans-serif" font-size="13" font-weight="bold">${escapeXml(
          line
        )}</text>`
      );
    });

    // Nodes inside the layer
    const nodes = layer.nodes.slice(0, 4);
    const gapX = 14;
    const nodeW = Math.floor((nodesAreaW - gapX * (nodes.length - 1)) / nodes.length);
    const nodeH = layerH - 22;
    const nodeY = y + 11;
    const maxTitleChars = Math.max(14, Math.floor((nodeW - 24) / 8.5));
    const maxDetailChars = Math.max(18, Math.floor((nodeW - 24) / 7));

    nodes.forEach((node, ni) => {
      const nx = nodesAreaX + ni * (nodeW + gapX);
      const nTitle = typeof node === 'string' ? node : node?.title || 'Componente';
      const nDetail = typeof node === 'string' ? '' : node?.detail || '';

      svgParts.push(
        `  <rect x="${nx}" y="${nodeY}" width="${nodeW}" height="${nodeH}" rx="10" fill="${pal.bg}" stroke="${pal.border}" stroke-width="1.4"/>`
      );

      const titleLines = wrapText(nTitle, maxTitleChars, 2);
      const detailLines = nDetail ? wrapText(nDetail, maxDetailChars, 2) : [];
      const totalBlockH = titleLines.length * 18 + (detailLines.length > 0 ? 6 + detailLines.length * 15 : 0);
      let curY = nodeY + Math.floor((nodeH - totalBlockH) / 2) + 14;

      titleLines.forEach((line) => {
        svgParts.push(
          `  <text x="${nx + Math.floor(nodeW / 2)}" y="${curY}" text-anchor="middle" fill="#f8fafc" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="bold">${escapeXml(
            line
          )}</text>`
        );
        curY += 18;
      });

      if (detailLines.length > 0) {
        curY += 4;
        detailLines.forEach((line) => {
          svgParts.push(
            `  <text x="${nx + Math.floor(nodeW / 2)}" y="${curY}" text-anchor="middle" fill="#cbd5e1" font-family="DejaVu Sans, Arial, sans-serif" font-size="12.5">${escapeXml(
              line
            )}</text>`
          );
          curY += 15;
        });
      }
    });

    // Connector arrow to next layer (explicit polygon arrowhead for full ImageMagick compatibility)
    if (idx < layerCount - 1) {
      const arrowX = nodesAreaX + Math.floor(nodesAreaW / 2);
      const y1 = y + layerH + 2;
      const y2 = y + layerH + gapY - 9;
      const tipY = y + layerH + gapY - 2;
      svgParts.push(
        `  <line x1="${arrowX}" y1="${y1}" x2="${arrowX}" y2="${y2}" stroke="#64748b" stroke-width="2.4"/>`,
        `  <polygon points="${arrowX - 6},${y2} ${arrowX + 6},${y2} ${arrowX},${tipY}" fill="#64748b"/>`
      );
    }
  });

  // Footer
  svgParts.push(
    `  <text x="${WIDTH - marginX}" y="${HEIGHT - 26}" text-anchor="end" fill="#64748b" font-family="DejaVu Sans, Arial, sans-serif" font-size="13">${escapeXml(
      footer
    )}</text>`,
    '</svg>'
  );

  return svgParts.join('\n');
}

/**
 * Renders an architecture diagram spec directly to an 8-bit PNG file (1200x675).
 */
export async function renderArchitecturePng(spec, outputPngPath) {
  fs.mkdirSync(path.dirname(outputPngPath), { recursive: true, mode: 0o700 });
  const svgContent = buildArchitectureSvg(spec);
  const svgPath = `${outputPngPath}.svg`;

  fs.writeFileSync(svgPath, svgContent, { mode: 0o600 });
  try {
    await execFileAsync('convert', ['-background', 'none', '-depth', '8', svgPath, `png:${outputPngPath}`], {
      timeout: 15000,
    });
    try {
      fs.chmodSync(outputPngPath, 0o600);
    } catch {
      // ignore
    }
    return { ok: true, path: outputPngPath, bytes: fs.statSync(outputPngPath).size };
  } finally {
    try {
      if (fs.existsSync(svgPath)) fs.unlinkSync(svgPath);
    } catch {
      // ignore
    }
  }
}
