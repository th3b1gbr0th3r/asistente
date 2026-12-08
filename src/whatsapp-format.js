import { parseApprovalCommand } from './core.js';

/**
 * Converts standard LLM Markdown (**bold**, ### headings) to native WhatsApp formatting
 * while preserving fenced code blocks and inline code untouched.
 */
export function formatForWhatsApp(text) {
  if (!text) return '';

  // Split by fenced code blocks first so code is never altered
  const segments = String(text).split(/(```[\s\S]*?```)/g);
  return segments
    .map((segment, idx) => {
      if (idx % 2 === 1) return segment; // fenced code block

      // Preserve inline code spans inside non-fenced text
      const inlineParts = segment.split(/(`[^`\n]+`)/g);
      return inlineParts
        .map((part, i) => {
          if (i % 2 === 1) return part; // inline code

          let out = part;
          // Convert Markdown headings (# Title -> *Title*)
          out = out.replace(/^#{1,6}\s+(.+)$/gm, '*$1*');
          // Convert **bold** -> *bold* (WhatsApp native bold)
          out = out.replace(/\*\*([^*\n]+)\*\*/g, '*$1*');
          // Convert Markdown list bullets "* item" at line start to "• item" so they don't clash with *bold*
          out = out.replace(/^(\s*)[*-]\s+/gm, '$1• ');
          return out;
        })
        .join('');
    })
    .join('');
}

/**
 * Returns true if an incoming text message should bypass inbound debouncing
 * and be processed immediately (slash commands, approvals/rejections).
 */
export function shouldBypassDebounce(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('/')) return true;
  if (parseApprovalCommand(trimmed)) return true;
  return false;
}
