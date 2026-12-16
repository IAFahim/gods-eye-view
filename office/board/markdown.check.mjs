// node office/board/markdown.check.mjs — the note renderer stays safe.
// (Not *.test.mjs: upstream's runner check only allows tests under src/ and server/.)
import assert from 'node:assert/strict';
import { renderMarkdown as md, splitNote, joinNote } from './markdown.js';

const cases = [];
const check = (name, fn) => cases.push([name, fn]);

/** No tag but the renderer's own, and no event handler or script URL. */
function assertSafe(html) {
  const tags = [...html.matchAll(/<\/?([a-zA-Z0-9]+)/g)].map((m) => m[1].toLowerCase());
  const allowed = new Set(['p', 'br', 'strong', 'em', 'del', 'code', 'pre', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'hr', 'a', 'span']);
  for (const tag of tags) assert.ok(allowed.has(tag), `unexpected tag <${tag}> in ${html}`);
  // Attributes only inside our own tags, and only these.
  for (const m of html.matchAll(/<[a-z0-9]+(\s[^>]*)?>/g)) {
    const attrs = [...(m[1] ?? '').matchAll(/\s([a-z-]+)=/g)].map((a) => a[1]);
    for (const a of attrs) assert.ok(['href', 'target', 'rel', 'class', 'aria-hidden'].includes(a), `attribute ${a} in ${m[0]}`);
  }
  for (const m of html.matchAll(/href="([^"]*)"/g)) assert.match(m[1], /^(https?:\/\/|mailto:)/i);
  assert.doesNotMatch(html, /javascript:/i);
}

check('script tags are text', () => {
  const html = md('<script>alert(1)</script>');
  assertSafe(html);
  assert.equal(html, '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
});
check('img onerror is text', () => assertSafe(md('<img src=x onerror=alert(1)>')));
check('javascript: link is dropped to its label', () => {
  const html = md('[click](javascript:alert(1))');
  assertSafe(html);
  assert.doesNotMatch(html, /<a /);
  assert.match(html, /^<p>click/);
});
check('other schemes are dropped', () => {
  for (const url of ['data:text/html,x', 'vbscript:x', 'JaVaScRiPt:x', '//evil.example', 'file:///etc/passwd'])
    assert.doesNotMatch(md(`[x](${url})`), /<a /, url);
});
check('a quote cannot leave the href', () => {
  const html = md('[x](https://a.example/"onmouseover="alert(1))');
  assertSafe(html);
  assert.doesNotMatch(html, /" onmouseover/);
});
check('bare links stay whole', () => {
  const html = md('see https://example.com/a_b_c?x=1&y=2.');
  assertSafe(html);
  assert.equal(html, '<p>see <a href="https://example.com/a_b_c?x=1&amp;y=2" target="_blank" rel="noopener noreferrer">https://example.com/a_b_c?x=1&amp;y=2</a>.</p>');
});
check('emphasis never reaches into an address', () => {
  const html = md('[a](https://x.example/_y_/*z*) and *b*');
  assertSafe(html);
  assert.match(html, /href="https:\/\/x\.example\/_y_\/\*z\*"/);
  assert.match(html, /<em>b<\/em>/);
});
check('bold, italic, code, strike', () => {
  assert.equal(md('**a** *b* _c_ `<d>` ~~e~~'), '<p><strong>a</strong> <em>b</em> <em>c</em> <code>&lt;d&gt;</code> <del>e</del></p>');
});
check('snake_case words stay', () => assert.equal(md('client_site_visit'), '<p>client_site_visit</p>'));
check('lists, checks, headings, quotes, rules, fences', () => {
  const html = md('# Head\n- one\n- [x] done\n1. first\n> said\n---\n```\n<b>raw</b>\n```');
  assertSafe(html);
  assert.equal(
    html,
    '<h4>Head</h4><ul><li>one</li><li><span class="md-check is-done" aria-hidden="true">☑</span> done</li></ul><ol><li>first</li></ol><blockquote>said</blockquote><hr><pre><code>&lt;b&gt;raw&lt;/b&gt;</code></pre>',
  );
});
check('lines in a paragraph break', () => assert.equal(md('a\nb\n\nc'), '<p>a<br>b</p><p>c</p>'));
check('control characters cannot forge a kept part', () => assertSafe(md('\u00010\u0002 [x](https://a.example)')));
check('first line is the title', () => {
  assert.deepEqual(splitNote('\n# Client visit \nGate code is at the desk.\n\n- bring ID'), {
    title: 'Client visit',
    note: 'Gate code is at the desk.\n\n- bring ID',
  });
  assert.deepEqual(splitNote('   '), { title: '', note: '' });
  assert.deepEqual(splitNote(joinNote('A', 'b\nc')), { title: 'A', note: 'b\nc' });
  assert.equal(splitNote('x'.repeat(200)).title.length, 120);
});

let failed = 0;
for (const [name, fn] of cases) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAIL ${name}\n     ${error.message}`);
  }
}
if (failed) process.exit(1);
console.log(`${cases.length} checks passed`);
