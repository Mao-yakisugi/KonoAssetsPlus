const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { tmpdir } = require("node:os");
const { execFileSync } = require("node:child_process");

const source = fs.readFileSync(path.join(__dirname, "../extension/dashboard.js"), "utf8").replace(/\r\n/g, "\n");
const functions = source.slice(source.indexOf("const _KAP_ACCENT_KEY"), source.indexOf("if (_i18n &&", source.indexOf("function injectKapBackupButtons")));
const observer = source.slice(source.lastIndexOf("(() => {\n  let scheduled"), source.lastIndexOf('document.getElementById("copy-token")'));
const dir = fs.mkdtempSync(path.join(tmpdir(), "dash-review-"));
try {
  const file = path.join(dir, "check.html");
  fs.writeFileSync(file, `<!doctype html><meta charset=utf-8>
  <button id="btn-create-backup">Create</button><div id="rows"></div>
  <script>
  let scans = 0, writes = 0;
  const query = document.querySelectorAll.bind(document);
  document.querySelectorAll = s => { if (s === "button") scans++; return query(s); };
  const _t = key => key, confirm = () => true, calls = [];
  const api = async url => { calls.push(url); return {ok:true}; };
  const showToast = () => {}, loadHealth = () => {}, loadBackups = () => {};
  ${functions}
  ${observer}
  const hasInlineStyleTag = document.querySelector("style") !== null;
  new MutationObserver(records => writes += records.length).observe(document.documentElement, {attributes:true, attributeFilter:["style"]});
  rows.innerHTML = '<table><tr><td>42</td><td><button data-kap-role="restore-backup" style="background:#ec2266">Restore</button></td></tr></table>';
  const restore = rows.querySelector("button");
  setTimeout(async () => {
    if (hasInlineStyleTag) return;
    if (restore.style.backgroundColor !== "rgb(14, 165, 233)") return;
    if (document.documentElement.style.getPropertyValue("--accent").trim() !== "#0ea5e9") return;
    restore.textContent = "復元";
    applyDashboardAccent("pink");
    if (restore.style.background) return;
    if (document.documentElement.style.getPropertyValue("--accent").trim() !== "#e11d48") return;
    applyDashboardAccent("skyblue");
    if (document.documentElement.style.getPropertyValue("--accent").trim() !== "#0ea5e9") return;
    await document.querySelector("#kap-prune-backups-btn").onclick();
  }, 500);
  setTimeout(async () => {
    if (scans !== 3 || writes < 2 || query(".kap-del-backup-btn").length !== 1) return;
    await document.querySelector(".kap-del-backup-btn").onclick();
    if (!rows.querySelector("tr") && calls.join() === "/api/backups/prune,/api/backups/delete")
      document.body.dataset.result = "passed";
  }, 1800);
  </script>`);
  const html = execFileSync(process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe",
    ["--headless", "--no-first-run", "--disable-background-networking", "--user-data-dir=" + path.join(dir,"profile"),
     "--virtual-time-budget=2400", "--dump-dom", pathToFileURL(file).href],
    {encoding:"utf8", stdio:["ignore","pipe","ignore"], timeout:20000});
  assert.ok(html.includes('data-result="passed"'), "ダッシュボード更新テスト失敗");
} finally {
  fs.rmSync(dir, {recursive:true, force:true, maxRetries:5});
}


