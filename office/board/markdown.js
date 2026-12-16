/**
 * Notes on the board are markdown, shared with the whole office, so this
 * renderer is escape-first: every character of the note is HTML-escaped
 * before any markup is added, and the only tags it ever writes are its own
 * (p, br, strong, em, del, code, pre, h4-h6, ul, ol, li, blockquote, hr, a).
 * Links keep only http, https and mailto addresses, open in a new tab and
 * carry rel="noopener noreferrer". No library: a small subset is all a pin
 * note needs, and nothing here can be talked into writing a script.
 *
 * The note box is one text: its first line is the pin's title, the rest is
 * the note (splitNote / joinNote). The board service keeps title and note
 * apart, so older pins read the same.
 */

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

/** Control characters out (the renderer uses \u0001 and \u0002 as markers). */
const clean = (text) =>
  String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');

const SAFE_URL = /^(?:https?:\/\/[^\s]+|mailto:[^\s]+)$/i;
const anchor = (href, label) =>
  `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`;

/**
 * Inline markup on one escaped line. Code spans and links are set aside
 * first, so emphasis never reaches into a link's address.
 */
function inline(escaped) {
  const kept = [];
  const keep = (html) => `\u0001${kept.push(html) - 1}\u0002`;
  let s = escaped.replace(/`([^`\n]+)`/g, (_, code) => keep(`<code>${code}</code>`));
  s = s.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (whole, label, url) =>
    SAFE_URL.test(url.replace(/&amp;/g, '&')) ? keep(anchor(url, label)) : label,
  );
  s = s.replace(/(^|[\s(])((?:https?:\/\/)[^\s<]*[^\s<.,;:!?)'"])/g, (whole, before, url) =>
    url.includes('&quot;') || url.includes('&#39;') ? whole : before + keep(anchor(url, url)),
  );
  s = s
    .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_\n]+?)__/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\s](?:[^*\n]*?[^*\s])?)\*(?![*\w])/g, '$1<em>$2</em>')
    .replace(/(^|[^_\w])_([^_\s](?:[^_\n]*?[^_\s])?)_(?![_\w])/g, '$1<em>$2</em>')
    .replace(/~~([^~\n]+?)~~/g, '<del>$1</del>');
  return s.replace(/\u0001(\d+)\u0002/g, (_, i) => kept[Number(i)] ?? '');
}

/**
 * Markdown to safe HTML.
 * @param {string} source
 * @param {{headingBase?: number}} [options] The tag level a `#` heading
 *   gets (default 4: a note sits inside a card that has its own title).
 */
export function renderMarkdown(source, { headingBase = 4 } = {}) {
  const lines = escapeHtml(clean(source)).split('\n');
  const out = [];
  let para = [];
  let quote = [];
  let list = null; // {tag, items}
  let fence = null;

  const flushPara = () => {
    if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`);
    para = [];
  };
  const flushQuote = () => {
    if (quote.length) out.push(`<blockquote>${quote.map(inline).join('<br>')}</blockquote>`);
    quote = [];
  };
  const flushList = () => {
    if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${i}</li>`).join('')}</${list.tag}>`);
    list = null;
  };
  const flush = () => {
    flushPara();
    flushQuote();
    flushList();
  };
  const addItem = (tag, html) => {
    flushPara();
    flushQuote();
    if (list && list.tag !== tag) flushList();
    list ??= { tag, items: [] };
    list.items.push(html);
  };

  for (const line of lines) {
    if (fence) {
      if (/^\s*```/.test(line)) {
        out.push(`<pre><code>${fence.join('\n')}</code></pre>`);
        fence = null;
      } else fence.push(line);
      continue;
    }
    if (/^\s*```/.test(line)) {
      flush();
      fence = [];
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    let m;
    if ((m = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line))) {
      flush();
      const level = Math.min(6, headingBase + m[1].length - 1);
      out.push(`<h${level}>${inline(m[2])}</h${level}>`);
    } else if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      out.push('<hr>');
    } else if ((m = /^\s*[-*+]\s+\[( |x|X)\]\s+(.*)$/.exec(line))) {
      const done = m[1].toLowerCase() === 'x';
      addItem('ul', `<span class="md-check${done ? ' is-done' : ''}" aria-hidden="true">${done ? '☑' : '☐'}</span> ${inline(m[2])}`);
    } else if ((m = /^\s*[-*+]\s+(.*)$/.exec(line))) {
      addItem('ul', inline(m[1]));
    } else if ((m = /^\s*\d{1,9}[.)]\s+(.*)$/.exec(line))) {
      addItem('ol', inline(m[1]));
    } else if ((m = /^\s{0,3}&gt;\s?(.*)$/.exec(line))) {
      flushPara();
      flushList();
      quote.push(m[1]);
    } else {
      flushQuote();
      flushList();
      para.push(line.trim());
    }
  }
  if (fence) out.push(`<pre><code>${fence.join('\n')}</code></pre>`);
  flush();
  return out.join('');
}

/** The note box's text split into the pin's title (its first line) and note. */
export function splitNote(text) {
  const lines = clean(text).split('\n');
  const first = lines.findIndex((l) => l.trim());
  if (first < 0) return { title: '', note: '' };
  const title = lines[first]
    .trim()
    .replace(/^#{1,6}\s+/, '')
    .replace(/\s+#*$/, '')
    .trim()
    .slice(0, 120);
  const note = lines
    .slice(first + 1)
    .join('\n')
    .replace(/^\s*\n/, '')
    .replace(/\s+$/, '');
  return { title, note };
}

/** A pin's title and note as one note-box text. */
export const joinNote = (title, note) => (note ? `${title ?? ''}\n${note}` : title ?? '');
