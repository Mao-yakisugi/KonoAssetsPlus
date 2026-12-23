const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");

// Baseline computeQueryRelevance (before Phase 4C)
function baseRelevance(asset, meta, tokens) {
  if (tokens.length === 0) return 0;
  const name = (asset.name || "").toLowerCase();
  const creator = (asset.creator || "").toLowerCase();
  const category = (meta?.category || "").toLowerCase();
  const tags = (meta?.tags || []).map((t) => t.toLowerCase());
  const avatars = (meta?.supportedAvatars || []).map((a) => a.toLowerCase());
  const boothId = String(asset.boothItemId ?? meta?.boothItemId ?? "");
  let total = 0;
  for (const tok of tokens) {
    let score = 0;
    if (name === tok) score += 120;
    else if (name.startsWith(tok)) score += 90;
    else if (name.includes(tok)) score += 60;
    if (creator === tok) score += 70;
    else if (creator.includes(tok)) score += 45;
    if (avatars.some((av) => av === tok)) score += 65;
    else if (avatars.some((av) => av.includes(tok))) score += 45;
    if (tags.some((tg) => tg === tok)) score += 55;
    else if (tags.some((tg) => tg.includes(tok))) score += 35;
    if (category && category.includes(tok)) score += 25;
    if (boothId && boothId === tok) score += 100;
    if (score === 0) return 0;
    total += score;
  }
  return total;
}

// Optimized Phase 4C computeQueryRelevance (zero intermediate arrays)
function scoreStringList(list, tok, exactBonus, partialBonus) {
  if (!list || list.length === 0) return 0;
  let hasPartial = false;
  for (let i = 0; i < list.length; i++) {
    const lower = list[i].toLowerCase();
    if (lower === tok) return exactBonus;
    if (!hasPartial && lower.includes(tok)) hasPartial = true;
  }
  return hasPartial ? partialBonus : 0;
}
function optRelevance(asset, meta, tokens) {
  if (tokens.length === 0) return 0;
  const name = (asset.name || "").toLowerCase();
  const creator = (asset.creator || "").toLowerCase();
  const category = (meta?.category || "").toLowerCase();
  const tags = meta?.tags;
  const avatars = meta?.supportedAvatars;
  const boothId = String(asset.boothItemId ?? meta?.boothItemId ?? "");
  let total = 0;
  for (let t = 0; t < tokens.length; t++) {
    const tok = tokens[t];
    let score = 0;
    if (name === tok) score += 120;
    else if (name.startsWith(tok)) score += 90;
    else if (name.includes(tok)) score += 60;
    if (creator === tok) score += 70;
    else if (creator.includes(tok)) score += 45;
    score += scoreStringList(avatars, tok, 65, 45);
    score += scoreStringList(tags, tok, 55, 35);
    if (category && category.includes(tok)) score += 25;
    if (boothId && boothId === tok) score += 100;
    if (score === 0) return 0;
    total += score;
  }
  return total;
}

// Synthetic 10,000 assets
const N = 10000;
const avatarsPool = ["Shinano", "Manuka", "Chocolat", "Selestia", "Lime", "Moe"];
const tagsPool = ["衣装", "髪型", "アクセサリー", "かわいい", "クール", "無料", "ギミック"];
const assets = [];
const metas = [];
for (let i = 0; i < N; i++) {
  assets.push({
    id: `id-${i}`,
    name: `Sample Asset ${i} ${i % 5 === 0 ? "Sailor" : "Casual"}`,
    creator: `Creator${i % 40}`,
    boothItemId: i % 3 === 0 ? 100000 + i : null,
  });
  metas.push({
    category: i % 2 === 0 ? "衣装" : "小物",
    tags: [tagsPool[i % tagsPool.length], tagsPool[(i + 2) % tagsPool.length], "shop:booth"],
    supportedAvatars: [avatarsPool[i % avatarsPool.length], avatarsPool[(i + 1) % avatarsPool.length]],
  });
}

const scenarios = [
  ["single avatar", ["shinano"]],
  ["multi token", ["sailor", "衣装"]],
  ["booth id", ["100005"]],
  ["creator + tag", ["creator7", "かわいい"]],
  ["no match", ["zzzz_nonexistent"]],
  ["mixed partial", ["asset", "co"]],
];

for (const [label, tokens] of scenarios) {
  // 100% equivalence check across all 10,000 assets
  for (let i = 0; i < N; i++) {
    const b = baseRelevance(assets[i], metas[i], tokens);
    const o = optRelevance(assets[i], metas[i], tokens);
    assert.equal(o, b, `Mismatch in ${label} at index ${i}`);
  }
  // Micro-benchmark (5 iterations)
  let t0 = performance.now();
  for (let r = 0; r < 5; r++) {
    let s = 0;
    for (let i = 0; i < N; i++) s += baseRelevance(assets[i], metas[i], tokens);
    if (s < 0) throw new Error();
  }
  const baseMs = (performance.now() - t0) / 5;

  t0 = performance.now();
  for (let r = 0; r < 5; r++) {
    let s = 0;
    for (let i = 0; i < N; i++) s += optRelevance(assets[i], metas[i], tokens);
    if (s < 0) throw new Error();
  }
  const optMs = (performance.now() - t0) / 5;
  console.log(`${label.padEnd(16)} base=${baseMs.toFixed(2)}ms opt=${optMs.toFixed(2)}ms speedup=${(baseMs / Math.max(optMs, 0.01)).toFixed(2)}x`);
}
console.log("PASS: 100% equivalence across 6 scenarios x 10,000 assets");
