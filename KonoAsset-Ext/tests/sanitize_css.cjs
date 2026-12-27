'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const scriptPath = path.resolve(
  __dirname,
  '../../KonoAsset-Plus/public/konoasset-plus.js',
);
const source = fs.readFileSync(scriptPath, 'utf8');

function extractAllSanitizeCss(src) {
  const headerRe = /function sanitizeCss\(raw\)\s*\{/g;
  const fns = [];
  let match;
  while ((match = headerRe.exec(src)) !== null) {
    const start = match.index;
    const openBrace = start + match[0].length - 1;
    let depth = 0;
    let end = -1;
    for (let i = openBrace; i < src.length; i += 1) {
      const ch = src[i];
      if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    assert.notEqual(end, -1, 'Unterminated sanitizeCss function body');
    const fnSource = src.slice(start, end);
    fns.push(vm.runInNewContext(`(${fnSource})`, { MAX_CUSTOM_CSS_CHARS: 65536 }));
    headerRe.lastIndex = end;
  }
  assert.equal(fns.length, 1, 'Expected single deduplicated sanitizeCss definition');
  return fns;
}

test('H-1 / M-01: sanitizeCss blocks @import, url(), backslash escapes, comment obfuscation, and legacy vectors', () => {
  const fns = extractAllSanitizeCss(source);
  const blocked = [
    '@import url("https://evil.example/x.css");',
    '@IMPORT "other.css";',
    '@im/*obfuscate*/port "evil.css";',
    '@\\69mport "https://evil.example/x.css";',
    '@\\69 mport url("https://evil.example/x.css");',
    'body { background: url(https://evil.example/a.png); }',
    "body { background: url('http://evil.example/a.png'); }",
    'body { background: url(//evil.example/a.png); }',
    'body { background: url(/api/stats); }',
    'body { background: u/*x*/rl(https://evil.example/a.png); }',
    'body { background: src("https://evil.example/a.png"); }',
    "body { background: SRC ( 'http://evil.example/a.png' ); }",
    'body { background: s/*x*/rc("https://evil.example/a.png"); }',
    'body { background: \\73rc("https://evil.example/a.png"); }',
    'body { background: \\75rl("https://evil.example/a.png"); }',
    'body { background: u\\72 l("https://evil.example/a.png"); }',
    'body { content: "\\2f\\2a"; }',
    '/* unclosed comment @import "evil.css"',
    '</style><script>alert(1)</script>',
    'div { width: expression(alert(1)); }',
    'div { background: url(javascript:alert(1)); }',
    'a'.repeat(65537),
  ];

  for (const sanitizeCss of fns) {
    for (const payload of blocked) {
      assert.equal(sanitizeCss(payload), null, `Should block payload: ${payload.slice(0, 60)}`);
    }
    const safe = 'body { color: #ffffff; padding: 8px; }';
    assert.equal(sanitizeCss(safe), safe);
    assert.equal(sanitizeCss(''), '');
    assert.equal(sanitizeCss(null), null);
  }
});

test('H-1: applyTheme sanitizes s.customCss before assigning themeEl.textContent', () => {
  assert.match(
    source,
    /const safeCustomCss = sanitizeCss\(s\.customCss \|\| ""\) \?\? "";\s*\r?\n\s*themeEl\.textContent = `\$\{presetCss\}\\n\$\{bgCss\}\\n\$\{safeCustomCss\}`;/,
  );
});
