import assert from 'node:assert/strict'
import test from 'node:test'
import { assertStaticHtml } from './verify-static-html.mjs'

test('文字列リテラルと静的な定数だけを埋め込むテンプレートを許可する', () => {
  assertStaticHtml('const color = dark ? "black" : "white"; el.innerHTML = `<i>${color}</i>`')
  assertStaticHtml('el.insertAdjacentHTML("afterbegin", "<i/>"); el.innerHTML = ""')
})

test('実行時の値や同名の引数、循環参照を含む HTML を拒否する', () => {
  for (const code of [
    'el.innerHTML = `<i>${user}</i>`',
    'el["innerHTML"] = user',
    'el.innerHTML += user',
    'const x = ""; function set(x) { el.innerHTML = x }',
    'const x = y, y = x; el.innerHTML = x',
    'el.insertAdjacentHTML("beforeend", ok ? "" : user)',
    'el["insertAdjacentHTML"]("beforeend", user)',
    'el.insertAdjacentHTML(...args, "")',
  ]) assert.throws(() => assertStaticHtml(code), /innerHTML|insertAdjacentHTML/, code)
})
