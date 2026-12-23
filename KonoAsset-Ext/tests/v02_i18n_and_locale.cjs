const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { parseSearchQuery, matchesAssetQuery } = require("../extension/search-query.js");

const EXT = path.resolve(__dirname, "..");
const PLUS = path.resolve(EXT, "..", "KonoAsset-Plus");

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

// 1. Verify 5-language extension locales parity
const extLangs = ["ja", "en", "ko", "zh-CN", "zh-TW"];
const extDicts = extLangs.map((l) => ({ lang: l, data: readJson(path.join(EXT, "extension/locales", `${l}.json`)) }));
const baseExtKeys = Object.keys(extDicts[0].data).sort();
for (const d of extDicts) {
  assert.deepEqual(Object.keys(d.data).sort(), baseExtKeys, `Extension locale key mismatch: ${d.lang}`);
}

// 2. Verify Chrome _locales parity
const chromeLangs = ["ja", "en", "ko", "zh_CN", "zh_TW"];
const chromeDicts = chromeLangs.map((l) => ({ lang: l, data: readJson(path.join(EXT, "extension/_locales", l, "messages.json")) }));
const baseChromeKeys = Object.keys(chromeDicts[0].data).sort();
for (const d of chromeDicts) {
  assert.deepEqual(Object.keys(d.data).sort(), baseChromeKeys, `Chrome _locales key mismatch: ${d.lang}`);
}

// 3. Verify KonoAsset-Plus locales parity
const plusFiles = [
  "src/locales/ja-JP.json",
  "src/locales/en-US.json",
  "src/locales/en-GB.json",
  "src/locales/zh-CN.json",
  "public/plus-locales/ko-KR.json",
  "public/plus-locales/zh-TW.json",
];
const plusDicts = plusFiles.map((f) => ({ file: f, data: readJson(path.join(PLUS, f)).data }));
const basePlusKeys = Object.keys(plusDicts[0].data).sort();
for (const d of plusDicts) {
  assert.deepEqual(Object.keys(d.data).sort(), basePlusKeys, `Plus locale key mismatch: ${d.file}`);
}

// 4. Non-UTF-8 / broken UTF-8 / Unicode NFC-NFD / long string resilience
const decoder = new TextDecoder("utf-8", { fatal: false });
const samples = [
  Buffer.from([0x82, 0xa0, 0x82, 0xa2]), // CP932 bytes interpreted lossily
  Buffer.from([0xff, 0xfe, 0x00, 0x61]), // Broken UTF-8
  Buffer.from("ハ\u309aッケーシ\u3099", "utf8"), // NFD Japanese
  Buffer.from("パッケージ".repeat(500), "utf8"), // Long string
];
for (const buf of samples) {
  const str = decoder.decode(buf);
  const parsed = parseSearchQuery(`tag:${str} -tag:R18`);
  assert.ok(Array.isArray(parsed.tagsAll));
  const ok = matchesAssetQuery(
    { id: "x", assetType: "OtherAsset", category: "", description: { name: str, creator: "", tags: [str] } },
    parsed
  );
  assert.equal(typeof ok, "boolean");
}
assert.equal("パ".normalize("NFC"), "ハ\u309a".normalize("NFC"));

// 5. Query parser parity with Rust search.rs
const pq = parseSearchQuery("tag:衣装 -tag:R18 file:.unitypackage cat:ドレス source:github sailor");
assert.deepEqual(pq.tagsAll, ["衣装"]);
assert.deepEqual(pq.tagsExclude, ["r18"]);
assert.equal(pq.fileQuery, ".unitypackage");
assert.deepEqual(pq.categories, ["ドレス"]);
assert.equal(pq.source, "github");
assert.deepEqual(pq.textTokens, ["sailor"]);

const sampleAsset = {
  id: "a1",
  assetType: "AvatarWearable",
  category: "ドレス",
  description: { name: "Sailor Dress", creator: "Alice", tags: ["衣装", "shop:github"] },
  supportedAvatars: ["Shinano"],
  meta: { source: "github" },
};
assert.equal(matchesAssetQuery(sampleAsset, pq), true);
assert.equal(matchesAssetQuery(sampleAsset, parseSearchQuery("tag:衣装 -tag:shop:github")), false);

console.log(`PASS: 5-language parity (${baseExtKeys.length} ext, ${baseChromeKeys.length} _locales, ${basePlusKeys.length} plus keys) + non-UTF-8/NFC-NFD + search-query parity`);
