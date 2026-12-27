const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const extRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(extRoot, "..");
const fromExt = (...parts) => path.join(extRoot, ...parts);
const fromRepo = (...parts) => path.join(repoRoot, ...parts);
const json = filePath => JSON.parse(fs.readFileSync(filePath, "utf8"));
function check(dicts, japanese) {
  for (const dict of dicts) {
    assert.deepEqual(Object.keys(dict).sort(), Object.keys(dicts[0]).sort());
    for (const [key,value] of Object.entries(dict)) {
      const placeholders = text => (text.match(/\{\w+\}/g) || []).sort();
      assert.deepEqual(placeholders(value), placeholders(dicts[0][key]), key);
      const emptyPrefix = japanese === dict && key === "mainnavbar:total-asset-count:foretext";
      assert.ok(typeof value === "string" && (value.trim() || emptyPrefix), key);
    }
  }
  console.log(dicts.length, Object.keys(dicts[0]).length);
}
check(["ja","en","ko","zh-CN","zh-TW"].map(c => json(fromExt("extension", "locales", `${c}.json`))));
const japanese = json(fromRepo("KonoAsset-Plus", "src", "locales", "ja-JP.json")).data;
check([json(fromRepo("KonoAsset-Plus", "src", "locales", "en-US.json")).data, japanese,
  ...["src/locales/en-GB","src/locales/zh-CN","public/plus-locales/ko-KR","public/plus-locales/zh-TW"].map(c => json(fromRepo("KonoAsset-Plus", `${c}.json`)).data)
], japanese);
const window = {};
const document = {documentElement:{}, querySelectorAll:()=>[]};
const fetch = async url => {
  if (url.includes("ko")) await new Promise(r=>setTimeout(r,30));
  return {ok:!url.includes("zh-TW"), json:async()=>({title:url})};
};
vm.runInNewContext(fs.readFileSync(fromExt("extension", "i18n.js"),"utf8"),{window,document,fetch});
(async()=>{
  const api = window.KapI18n;
  const calls = [];
  api.onChange(lang=>calls.push(lang));
  await Promise.all([api.setLang("ko"),api.setLang("en")]);
  await api.setLang("en");
  await api.setLang("zh-TW");
  assert.deepEqual(calls,["en","ja"]);
  assert.equal(api.getLang(),"ja");
  console.log("OK");
})();

// Exercise the isolated API lifecycle with an in-memory message port.
// Verify fail-closed behavior when location.hash is missing.
{
  const badFrame = {};
  let badBootstrap;
  badFrame.addEventListener = (type, cb) => { if (type === "message") badBootstrap = cb; };
  const badParent = {};
  badFrame.parent = badParent;
  const badPort = { postMessage() {}, close() {} };
  const badDom = { currentScript: { nonce: "dummy" }, head: { append() {} }, body: { append() {} }, createElement: () => ({}) };
  vm.runInNewContext(fs.readFileSync(fromExt("extension", "plugin-frame.js"), "utf8"), {
    window: badFrame, parent: badParent, document: badDom, location: { hash: "", origin: "http://127.0.0.1:18321" },
  });
  badBootstrap({ source: badParent, origin: "http://127.0.0.1:18321", ports: [badPort], data: { id: "demo", permissions: ["i18n"], lang: "ja" } });
  assert.equal(badFrame.api, undefined);
}

const frame = {};
let bootstrap, disposed = false, events = 0;
frame.addEventListener = (type, cb)=>{ if(type === "message") bootstrap=cb; };
const parent = {};
const messages=[];
const port={ postMessage:data=>messages.push(data),close:()=>{} };
frame.parent = parent;
const dom = {currentScript:{nonce:"dummy",dataset:{parentOrigins:"tauri://localhost https://tauri.localhost"}},head:{append(){}},body:{append(){}},createElement:()=>({})};
const handshakeToken = "test-handshake-token";
const replaceCalls = [];
const loc = { origin: "http://127.0.0.1:18321", pathname: "/plugin-frame", search: "?v=1", hash: `#${handshakeToken}` };
const historyMock = { replaceState: (...args) => { replaceCalls.push(args); loc.hash = ""; } };
vm.runInNewContext(fs.readFileSync(fromExt("extension", "plugin-frame.js"),"utf8"),{window:frame,parent,document:dom,location:loc,history:historyMock});
assert.equal(replaceCalls.length, 1);
assert.deepEqual(replaceCalls[0], [null, "", "/plugin-frame?v=1"]);
assert.equal(loc.hash, "");
bootstrap({source:{},origin:loc.origin,ports:[port],data:{id:"demo",permissions:["i18n"],lang:"ja"}});
assert.equal(frame.api, undefined);
assert.equal(messages.length, 0);
for (const origin of ["null", "", "https://example.invalid", "http://127.0.0.1:18322", "http://localhost:1420", "https://tauri.localhost.example.invalid"]) {
  bootstrap({source:parent,origin,ports:[port],data:{id:"demo",permissions:["i18n"],lang:"ja"}});
  assert.equal(frame.api, undefined);
  assert.equal(messages.length, 0);
}
(async () => {
await bootstrap({source:parent,origin:"https://tauri.localhost",ports:[port],data:{id:"demo",permissions:["i18n"],lang:"ja"}});
assert.equal(messages[0].op, "handshake_ok");
assert.equal(messages[0].handshakeToken, handshakeToken);
assert.equal(messages[1].op, "ready");
assert.equal(messages[1].handshakeToken, handshakeToken);
assert.throws(()=>frame.api.assets.list(), /Permission denied/);
assert.throws(()=>frame.api.storage.set("test",1), /Permission denied/);
const off=frame.api.i18n.onLangChange(()=>events++);
port.onmessage({data:{op:"language",lang:"ko"}});
off();
port.onmessage({data:{op:"language",lang:"en"}});
assert.equal(events,1);
frame.api.dispose(()=>{disposed=true;});
port.onmessage({data:{op:"dispose"}});
assert.ok(disposed);
assert.equal(messages.at(-1).op,"disposed");

// Verify official-theme-pack renderer 5-language dictionary integrity and dynamic switch.
{
  const themeSrc = fs.readFileSync(fromExt("bundled_plugins", "official-theme-pack", "renderer.js"), "utf8");
  const dictMatch = themeSrc.match(/const OTP_I18N = (\{[\s\S]*?\n  \});/);
  assert.ok(dictMatch, "OTP_I18N dictionary missing in official-theme-pack/renderer.js");
  const otpDict = vm.runInNewContext(`(${dictMatch[1]})`);
  const keys = Object.keys(otpDict);
  assert.ok(keys.length >= 60, `Expected full OTP_I18N dictionary, got ${keys.length} keys`);
  for (const key of keys) {
    const arr = otpDict[key];
    assert.ok(Array.isArray(arr) && arr.length === 5, `OTP_I18N.${key} must have 5 languages`);
    const ph0 = (arr[0].match(/\{\w+\}/g) || []).sort();
    for (let i = 0; i < 5; i++) {
      assert.ok(typeof arr[i] === "string" && arr[i].trim(), `OTP_I18N.${key}[${i}] must be non-empty`);
      assert.deepEqual((arr[i].match(/\{\w+\}/g) || []).sort(), ph0, `OTP_I18N.${key}[${i}] placeholder mismatch`);
    }
  }
  console.log("OTP_I18N", keys.length);
}
})().catch(err => { console.error(err); process.exit(1); });
