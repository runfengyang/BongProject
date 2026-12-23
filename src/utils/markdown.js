import { marked } from 'marked';
import DOMPurify from 'dompurify';
import katex from 'katex';
import 'katex/dist/katex.min.css';

// Configure marked options
marked.use({
  gfm: true,
  breaks: true,
});

const MATH_TOKEN_PREFIX = '@@BM_MATH_';
const CODE_TOKEN_PREFIX = '@@BM_CODE_';

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function escapeAttribute(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function renderMath(tex, displayMode = false) {
  const html = katex.renderToString(tex, {
    displayMode,
    throwOnError: false,
    output: 'html'
  });
  const className = displayMode ? 'note-math note-math-display' : 'note-math note-math-inline';
  // `data-bm-tex` keeps the original TeX reachable for the editable preview,
  // which serializes the rendered DOM back to Markdown.
  const sourceAttr = ` data-bm-tex="${escapeAttribute(tex.trim())}"`;
  return displayMode
    ? `<div class="${className}"${sourceAttr}>${html}</div>`
    : `<span class="${className}"${sourceAttr}>${html}</span>`;
}

function extractCodeTokens(content) {
  const tokens = [];
  const processed = content.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`/g, (code) => {
    const token = `${CODE_TOKEN_PREFIX}${tokens.length}@@`;
    tokens.push({ token, code });
    return token;
  });

  return { processed, tokens };
}

function restoreCodeTokens(content, tokens) {
  return tokens.reduce((output, { token, code }) => {
    return output.replace(new RegExp(escapeRegExp(token), 'g'), code);
  }, content);
}

function extractMathTokens(content) {
  const tokens = [];
  const stash = (tex, displayMode) => {
    const token = `${MATH_TOKEN_PREFIX}${tokens.length}@@`;
    tokens.push({
      token,
      displayMode,
      html: renderMath(tex.trim(), displayMode)
    });
    return token;
  };

  const codeResult = extractCodeTokens(content);

  let processed = codeResult.processed.replace(/\$\$([\s\S]+?)\$\$/g, (_, tex) => {
    return `\n\n${stash(tex, true)}\n\n`;
  });

  processed = processed.replace(/\\\[([\s\S]+?)\\\]/g, (_, tex) => {
    return `\n\n${stash(tex, true)}\n\n`;
  });

  processed = processed.replace(/\\\(([^\n]+?)\\\)/g, (_, tex) => {
    return stash(tex, false);
  });

  processed = processed.replace(/(^|[^\\$])\$([^\n$]+?)\$/g, (match, prefix, tex) => {
    return `${prefix}${stash(tex, false)}`;
  });

  processed = restoreCodeTokens(processed, codeResult.tokens);

  return { processed, tokens };
}

function restoreMathTokens(html, tokens) {
  if (!tokens.length || !html) return html;
  // Display math arrived as its own paragraph (`<p>@@BM_MATH_n@@</p>`) and must
  // replace that paragraph instead of nesting a block element inside it.
  const withoutDisplayParagraphs = html.replace(/<p>\s*@@BM_MATH_(\d+)@@\s*<\/p>/g, (match, index) => {
    const token = tokens[Number(index)];
    return token && token.displayMode ? token.html : match;
  });
  return withoutDisplayParagraphs.replace(/@@BM_MATH_(\d+)@@/g, (match, index) => {
    const token = tokens[Number(index)];
    return token ? token.html : match;
  });
}

const SANITIZE_OPTIONS = {
  ALLOWED_TAGS: [
    'p', 'br', 'hr',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'blockquote', 'pre', 'code',
    'ul', 'ol', 'li',
    'strong', 'em', 'del', 's', 'ins', 'mark',
    'a', 'img',
    'input',
    'table', 'thead', 'tbody', 'tr', 'th', 'td',
    'div', 'span', 'sup', 'sub'
  ],
  ALLOWED_ATTR: [
    'href', 'title', 'target', 'rel',
    'src', 'alt', 'width', 'height',
    'class', 'id',
    'align', 'colspan', 'rowspan',
    'type', 'checked', 'disabled',
    'aria-hidden'
  ],
  ALLOW_DATA_ATTR: false,
  // Local notes serve images from file:// URLs under the app data dir.
  ALLOWED_URI_REGEXP: /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|file|bpfile):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i
};

// Notes longer than this are rendered as virtualized chunks (viewport window)
// instead of one giant DOM tree: a 600 KB note with formulas is several MB of
// rendered HTML and hundreds of thousands of nodes, which froze / crashed the
// renderer when built all at once.
export const LONG_MARKDOWN_CHARS = 50000;
const CHUNK_MAX_CHARS = 12000;
const CHUNK_MIN_CHARS = 4000;

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function preprocessMarkdown(content, baseDir = '') {
  // Convert local image paths to file:// URLs before parsing.
  const processedContent = content.replace(
    /!\[([^\]]*)\]\(([^)]+)\)/g,
    (match, alt, src) => {
      if (src.match(/^https?:\/\//i) || src.match(/^data:/i) || src.match(/^file:\/\//i)) {
        return match;
      }
      const cleanSrc = src.replace(/^\.?\//, '');
      const scheme = (typeof window !== 'undefined' && window.__BP_IMAGE_SCHEME__) || 'file://'
      const fileUrl = encodeURI(`${scheme}${baseDir ? baseDir + '/' : ''}${cleanSrc}`);
      return `![${alt}](${fileUrl})`;
    }
  );
  const { processed, tokens } = extractMathTokens(processedContent);
  return { processed, tokens };
}

/**
 * Render markdown content to sanitized HTML
 * @param {string} content - Markdown content to render
 * @param {string} baseDir - Base directory for resolving local image paths
 * @returns {string} Sanitized HTML string
 */
export function renderMarkdown(content, baseDir = '') {
  if (!content || typeof content !== 'string') {
    return '';
  }

  try {
    const { processed, tokens } = preprocessMarkdown(content, baseDir);
    const rawHtml = marked.parse(processed);
    const cleanHtml = DOMPurify.sanitize(rawHtml, SANITIZE_OPTIONS);
    return restoreMathTokens(cleanHtml, tokens);
  } catch (error) {
    console.error('[renderMarkdown] Error:', error);
    return escapeHtml(content);
  }
}

export function isLongMarkdown(content) {
  return typeof content === 'string' && content.length > LONG_MARKDOWN_CHARS;
}

function estimateChunkHeight(raw) {
  if (!raw) return 0;
  let rows = 0;
  for (const line of raw.split('\n')) {
    if (!line.trim()) {
      rows += 0.45;
      continue;
    }
    rows += Math.max(1, Math.ceil(line.length / 58));
  }
  return Math.max(48, Math.round(rows * 26 + 16));
}

/**
 * Split long markdown into independently renderable chunks at top-level block
 * boundaries (marked tokens never cut a code fence, table, list or math block).
 * `marked.lexer` resolves inline syntax and link definitions for the whole
 * document, so each chunk can later be rendered with `marked.parser(chunk.tokens)`
 * and the chunks still behave like one document.
 */
export function prepareMarkdownChunks(content, baseDir = '', options = {}) {
  const maxChars = options.maxChars || CHUNK_MAX_CHARS;
  const minChars = Math.min(CHUNK_MIN_CHARS, Math.floor(maxChars / 3));
  if (!content || typeof content !== 'string') return { chunks: [], tokens: [] };

  let lexed = [];
  let tokens = [];
  try {
    const pre = preprocessMarkdown(content, baseDir);
    tokens = pre.tokens;
    lexed = marked.lexer(pre.processed);
  } catch (error) {
    console.error('[prepareMarkdownChunks] Error:', error);
    return { chunks: [], tokens: [] };
  }

  const chunks = [];
  let current = null;
  const begin = () => ({ raw: '', tokens: [], headings: [] });
  const flush = () => {
    if (!current) return;
    if (current.tokens.some(token => token.type !== 'space')) {
      chunks.push({
        index: chunks.length,
        raw: current.raw,
        tokens: current.tokens,
        headings: current.headings,
        estimate: estimateChunkHeight(current.raw)
      });
    }
    current = null;
  };

  for (const token of lexed) {
    if (!current) {
      if (token.type === 'space') continue;
      current = begin();
    }
    if (token.type === 'heading' && current.tokens.length && current.raw.trim().length >= minChars) {
      flush();
      current = begin();
    }
    current.tokens.push(token);
    current.raw += token.raw;
    if (token.type === 'heading') {
      const text = String(token.text || '').replace(/\s+/g, ' ').trim();
      current.headings.push({ level: Number(token.depth) || 1, text: text || '标题' });
    }
    if (current.raw.length >= maxChars) flush();
  }
  flush();

  return { chunks, tokens };
}

export function renderMarkdownChunk(chunk, tokens = [], baseDir = '') {
  if (!chunk || !Array.isArray(chunk.tokens) || !chunk.tokens.length) return '';
  try {
    const rawHtml = marked.parser(chunk.tokens);
    const cleanHtml = DOMPurify.sanitize(rawHtml, SANITIZE_OPTIONS);
    return restoreMathTokens(cleanHtml, tokens);
  } catch (error) {
    console.error('[renderMarkdownChunk] Error:', error);
    return `<pre>${escapeHtml(chunk.raw || '')}</pre>`;
  }
}

/**
 * Extract plain text preview from markdown content
 * @param {string} content - Markdown content
 * @param {number} maxLength - Maximum length of preview text
 * @returns {string} Plain text preview
 */
export function extractPreview(content, maxLength = 100) {
  if (!content || typeof content !== 'string') {
    return '';
  }

  // Remove code blocks
  let text = content.replace(/```[\s\S]*?```/g, '');
  text = text.replace(/`[^`]*`/g, '');

  // Remove images
  text = text.replace(/!\[([^\]]*)\]\([^)]+\)/g, '');

  // Remove links but keep text
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  text = text.replace(/<[^>]+>/g, '');

  // Remove HTML tags
  text = text.replace(/<[^>]*>/g, '');

  // Remove heading markers
  text = text.replace(/^#{1,6}\s+/gm, '');

  // Remove list markers
  text = text.replace(/^[-*+]\s+/gm, '');
  text = text.replace(/^\d+\.\s+/gm, '');

  // Remove blockquote markers
  text = text.replace(/^>\s*/gm, '');

  // Remove emphasis markers
  text = text.replace(/(\*{1,2}|_{1,2})([^*_]+)\1/g, '$2');
  text = text.replace(/~~([^~]+)~~/g, '$1');

  // Normalize whitespace
  text = text.replace(/\s+/g, ' ').trim();

  // Truncate if necessary
  if (text.length > maxLength) {
    text = text.substring(0, maxLength).trim() + '...';
  }

  return text;
}

/**
 * Count non-whitespace characters in content
 * @param {string} content - Text content to count
 * @returns {number} Count of non-whitespace characters
 */
export function countChars(content) {
  if (!content || typeof content !== 'string') {
    return 0;
  }

  // Remove all whitespace characters and count remaining characters
  return content.replace(/\s/g, '').length;
}

export default {
  renderMarkdown,
  extractPreview,
  countChars
};
