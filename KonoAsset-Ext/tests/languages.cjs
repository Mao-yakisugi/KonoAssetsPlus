const fs = require("node:fs");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const json = path => JSON.parse(fs.readFileSync(path, "utf8"));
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
check(["ja","en","ko","zh-CN","zh-TW"].map(c => json(`extension/locales/${c}.json`)));
const japanese = json("../KonoAsset-Plus/src/locales/ja-JP.json").data;
check([json("../KonoAsset-Plus/src/locales/en-US.json").data, japanese,
  ...["src/locales/en-GB","src/locales/zh-CN","public/plus-locales/ko-KR","public/plus-locales/zh-TW"].map(c => json(`../KonoAsset-Plus/${c}.json`).data)
], japanese);
const window = {};
const document = {documentElement:{}, querySelectorAll:()=>[]};
const fetch = async url => {
  if (url.includes("ko")) await new Promise(r=>setTimeout(r,30));
  return {ok:!url.includes("zh-TW"), json:async()=>({title:url})};
};
vm.runInNewContext(fs.readFileSync("extension/i18n.js","utf8"),{window,document,fetch});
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
// Verify fail-closed behavior when location.hash or handshakeToken is missing/mismatched.
{
  const badFrame = {};
  let badBootstrap;
  badFrame.addEventListener = (type, cb) => { if (type === "message") badBootstrap = cb; };
  const badParent = {};
  const badPort = { postMessage() {}, close() {} };
  const badDom = { currentScript: { nonce: "dummy" }, head: { append() {} }, body: { append() {} }, createElement: () => ({}) };
  vm.runInNewContext(fs.readFileSync("extension/plugin-frame.js", "utf8"), {
    window: badFrame, parent: badParent, document: badDom, location: { hash: "" },
  });
  badBootstrap({ source: badParent, ports: [badPort], data: { id: "demo", permissions: ["i18n"], lang: "ja", handshakeToken: "" } });
  assert.equal(badFrame.api, undefined);

  const mismatchFrame = {};
  let mismatchBootstrap;
  mismatchFrame.addEventListener = (type, cb) => { if (type === "message") mismatchBootstrap = cb; };
  vm.runInNewContext(fs.readFileSync("extension/plugin-frame.js", "utf8"), {
    window: mismatchFrame, parent: badParent, document: badDom, location: { hash: "#expected-token" },
  });
  mismatchBootstrap({ source: badParent, ports: [badPort], data: { id: "demo", permissions: ["i18n"], lang: "ja" } });
  assert.equal(mismatchFrame.api, undefined);
  mismatchBootstrap({ source: badParent, ports: [badPort], data: { id: "demo", permissions: ["i18n"], lang: "ja", handshakeToken: "wrong-token" } });
  assert.equal(mismatchFrame.api, undefined);
}

const frame = {};
let bootstrap, disposed = false, events = 0;
frame.addEventListener = (type, cb)=>{ if(type === "message") bootstrap=cb; };
const parent = {};
const messages=[];
const port={ postMessage:data=>messages.push(data),close:()=>{} };
const dom = {currentScript:{nonce:"dummy"},head:{append(){}},body:{append(){}},createElement:()=>({})};
const handshakeToken = "test-handshake-token";
vm.runInNewContext(fs.readFileSync("extension/plugin-frame.js","utf8"),{window:frame,parent,document:dom,location:{hash:`#${handshakeToken}`}});
bootstrap({source:parent,ports:[port],data:{id:"demo",permissions:["i18n"],lang:"ja",handshakeToken}});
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
