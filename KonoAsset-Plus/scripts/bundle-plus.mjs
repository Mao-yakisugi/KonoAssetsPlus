import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Script } from 'node:vm'
import { assertStaticHtml } from './verify-static-html.mjs'

const root = path.resolve(import.meta.dirname, '..')
const sourceDir = path.join(root, 'plus')
const target = path.join(root, 'public/konoasset-plus.js')

// 読み込み順を固定する。すべての宣言は同じ IIFE 内に閉じ、起動処理は最後に置く。
const sources = [
  'bridge/endpoint.js',
  'i18n/languages.js',
  'theme/presets.js',
  'settings/storage.js',
  'i18n/tutorial.js',
  'i18n/plugins.js',
  'i18n/plugin-extras.js',
  'i18n/bundled.js',
  'i18n/labels.js',
  'i18n/translate.js',
  'ui/common.js',
  'bridge/status.js',
  'bridge/sync.js',
  'bridge/reconnect.js',
  'bridge/port-controls.js',
  'theme/apply.js',
  'theme/controls.js',
  'plugins/theme.js',
  'plugins/api.js',
  'plugins/runtime.js',
  'plugins/dialogs.js',
  'plugins/install.js',
  'plugins/details.js',
  'plugins/list.js',
  'mcp/status.js',
  'mcp/controls.js',
  'settings/migration.js',
  'settings/shortcuts.js',
  'settings/shortcut-controls.js',
  'settings/io.js',
  'settings/updater.js',
  'settings/tray.js',
  'ui/sidebar.js',
  'ui/tutorial.js',
  'ui/extensions.js',
  'ui/styles.js',
  'ui/settings-modal.js',
  'ui/plugins-modal.js',
  'startup.js',
]

function readSource(filename) {
  return fs.readFileSync(filename, 'utf8').replaceAll('\r\n', '\n')
}

export function plusFactory() {
  const files = fs
    .readdirSync(sourceDir, { recursive: true })
    .filter((name) => name.endsWith('.js'))
    .map((name) => name.split(path.sep).join('/'))
  const missing = files.filter((name) => !sources.includes(name))
  if (missing.length || new Set(sources).size !== sources.length) {
    throw new Error(
      `plus/ の登録漏れまたは重複を確認してください ${missing.join(', ')}`,
    )
  }
  const parts = sources.map((name) => {
    const code = readSource(path.join(sourceDir, name))
    new Script(code, { filename: name })
    return `  // plus/${name}\n${code}`
  })
  const factory = `((getBridgeIpc = () => null) => {
  if (window.__KAP_NO_EXT__ || window.__KONOASSET_PLUS_LOADED__ || new URLSearchParams(location.search).has("noext")) return;
  window.__KONOASSET_PLUS_LOADED__ = true;

${parts.join('\n')}})`
  new Script(factory, { filename: target })
  assertStaticHtml(factory)
  return factory
}

function bundlePlus() {
  // 単独の公開スクリプトは権限を持たない。
  const factory = plusFactory()
  const output = `/* KonoAsset+Plus unified UI module (v1.0.0) */
/* 編集元は plus/ です。変更後に pnpm run bundle:plus で再生成してください。 */
${factory}();
`
  return output
}

export function syncPlus(write = false) {
  const output = bundlePlus()
  if (fs.existsSync(target) && readSource(target) === output) return
  if (!write)
    throw new Error(
      '公開用 JS が未同期です。pnpm run bundle:plus を実行してください。',
    )
  fs.writeFileSync(target, output)
}

export function plusPlugin() {
  return {
    name: 'konoasset-plus',
    resolveId(id) {
      if (id === 'virtual:konoasset-plus') return '\0' + id
    },
    load(id) {
      if (id === '\0virtual:konoasset-plus') return 'export default ' + plusFactory()
    },
    buildStart() {
      syncPlus(!process.env.VITEST)
    },
    handleHotUpdate({ file, server }) {
      if (
        path.normalize(file).startsWith(sourceDir + path.sep) &&
        file.endsWith('.js')
      ) {
        syncPlus(true)
        const module = server.moduleGraph.getModuleById('\0virtual:konoasset-plus')
        if (module) server.moduleGraph.invalidateModule(module)
        server.ws.send({ type: 'full-reload', path: '*' })
        return []
      }
    },
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  syncPlus(process.argv.includes('--write'))
  console.log(`[bundle-plus] OK (${sources.length} files)`)
}
