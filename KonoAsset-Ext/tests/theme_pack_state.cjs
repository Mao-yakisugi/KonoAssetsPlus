'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const rendererPath = path.resolve(
  __dirname,
  '../bundled_plugins/official-theme-pack/renderer.js',
);
const rendererSource = fs.readFileSync(rendererPath, 'utf8');

test('FIND-05: official-theme-pack ignores __proto__, constructor, prototype, unknown keys, and invalid types', async () => {
  assert.doesNotMatch(
    rendererSource,
    /Object\.assign\(\s*defaultState\(\)/,
    'renderer.js must not use Object.assign(defaultState(), saved)',
  );

  let appliedPayload = null;
  const poisoned = JSON.parse(
    '{"presetId":"sky","accent":"#0284c7","border":"#7dd3fc","text":"#ffffff","radius":14,"bgMode":"invalid","bgFit":"bad","fontPreset":"evil","glassBlur":"99","surfaceOpacity":null,"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted2":true}},"prototype":{"polluted3":true},"unknownKey":"should-not-copy"}',
  );

  const api = {
    id: 'official-theme-pack',
    i18n: { getLang: () => 'ja' },
    storage: {
      get: async (key) => (key === 'theme_studio_v2' ? poisoned : null),
      set: async () => {},
    },
    theme: {
      listMedia: async () => ({}),
      set: async (payload) => {
        appliedPayload = payload;
      },
    },
    ui: {
      registerSettingsPanel: () => {},
    },
  };

  const sandbox = {
    api,
    document: { createElement: () => ({}) },
    setTimeout,
    clearTimeout,
    Object,
    Array,
    Set,
    Number,
    Math,
    Date,
  };
  vm.runInNewContext(rendererSource, sandbox);

  // loadInitialState() は非同期なのでマイクロタスクを数回進める。
  for (let i = 0; i < 10; i += 1) {
    await new Promise((r) => setImmediate(r));
  }

  assert.equal(({}).polluted, undefined, 'Object.prototype must not be polluted');
  assert.equal(({}).polluted2, undefined, 'Object.prototype must not be polluted via constructor');
  assert.equal(({}).polluted3, undefined, 'Object.prototype must not be polluted via prototype');
  assert.ok(appliedPayload, 'theme.set should have been called');
  assert.equal(appliedPayload['--kap-plugin-accent'], '#0284c7');
  assert.equal(appliedPayload.radius, 14);
  assert.equal(appliedPayload.bgMode, 'none');
  assert.equal(appliedPayload.fontPreset, 'default');
  assert.equal(appliedPayload.glassBlur, 0);
  assert.equal(appliedPayload.surfaceOpacity, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(appliedPayload, 'unknownKey'), false);
});
