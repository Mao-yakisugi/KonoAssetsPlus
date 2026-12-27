const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");

async function check(status, registered, mismatch = false) {
  const item = {id: 42, referrer: "https://booth.pm/ja/items/42", filename: "dummy.zip"};
  const session = {};
  let created, changed, done, badge, notice, posts = 0;
  const chrome = {
    downloads: {
      onCreated: {addListener(fn) { created = fn; }},
      onChanged: {addListener(fn) { changed = fn; }},
      search(_, callback) { done = callback([item]); },
    },
    runtime: {onMessage: {addListener() {}}},
    storage: {
      session: {
        get: async () => session,
        set: async obj => Object.assign(session, obj),
        remove: async key => { delete session[key]; },
      },
      local: {
        get: async () => ({api_token: "test"}),
        set: async data => { notice = data.downloadLinkFailed; },
      },
    },
    action: {setBadgeText: async opts => { badge = opts.text; }},
  };
  async function fetch(url, opts) {
    if (url.endsWith("/api/extension/ping")) {
      return {status: 200, ok: true, json: async () => ({ok: true})};
    }
    if (url.endsWith("/config")) {
      return {ok: true, json: async () => ({libraryId: "A", libraryManaged:true, targetMatch: !mismatch})};
    }
    posts++;
    assert.equal(opts.headers["X-KonoAsset-Library-Id"], "A");
    assert.equal(opts.headers["X-KonoAsset-Token"], "test");
    return {status, ok: status === 200, json: async () => ({ok: registered})};
  }
  const sandbox = {
    chrome,
    fetch,
    URL,
    importScripts() {},
    KapPortSync: {
      getStoredPort: async () => 18321,
      resolveBridgePort: async () => ({port: 18321, healthy: true, switched: false, source: "test"}),
      ensureAuthenticatedPort: async () => true,
      clearAuthenticatedPorts() {},
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../extension/background.js"), "utf8"), sandbox);
  created(item);
  const event = {id: item.id, state: {current:"complete"}};
  await changed(event);
  await done;
  await changed(event);
  assert.equal(posts, mismatch ? 0 : 1);
  const failure = mismatch || status !== 200 || !registered;
  assert.equal(notice, failure ? true : undefined);
  assert.equal(badge, failure ? "!" : undefined);
}

(async () => {
  await check(200, true);
  await check(409, false);
  await check(200, false);
  await check(200, true, true);
  console.log("OK download registration, HTTP 409, application error, mismatch, no replay");
})().catch(error => { console.error(error); process.exitCode = 1; });
