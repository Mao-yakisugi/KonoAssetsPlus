import ts from 'typescript'

// ファイルをまたぐ定数もバンドル時と同じスコープで解決する。外部モジュールは読み込まない。
export function assertStaticHtml(code) {
  const name = 'plus.js'
  const options = { allowJs: true, noLib: true, noResolve: true }
  const source = ts.createSourceFile(name, code, ts.ScriptTarget.Latest, true)
  const host = ts.createCompilerHost(options)
  host.getSourceFile = (file) => file === name ? source : undefined
  const checker = ts.createProgram([name], options, host).getTypeChecker()
  const constants = new Map()

  function isStatic(node) {
    if (!node) return false
    if (ts.isStringLiteralLike(node)) return true
    if (ts.isParenthesizedExpression(node)) return isStatic(node.expression)
    if (ts.isTemplateExpression(node))
      return node.templateSpans.every((span) => isStatic(span.expression))
    if (ts.isConditionalExpression(node))
      return isStatic(node.whenTrue) && isStatic(node.whenFalse)
    if (!ts.isIdentifier(node)) return false
    const decl = checker.getSymbolAtLocation(node)?.valueDeclaration
    if (!decl || !ts.isVariableDeclaration(decl) || !(decl.parent.flags & ts.NodeFlags.Const))
      return false
    if (!constants.has(decl)) {
      constants.set(decl, false) // 循環参照は拒否する
      constants.set(decl, isStatic(decl.initializer))
    }
    return constants.get(decl)
  }

  function member(node) {
    if (ts.isParenthesizedExpression(node)) return member(node.expression)
    if (ts.isPropertyAccessExpression(node)) return node.name.text
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression))
      return node.argumentExpression.text
  }

  function visit(node) {
    const writesHtml = ts.isBinaryExpression(node) && member(node.left) === 'innerHTML' &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    const insertsHtml = ts.isCallExpression(node) && member(node.expression) === 'insertAdjacentHTML'
    if ((writesHtml && (node.operatorToken.kind !== ts.SyntaxKind.EqualsToken || !isStatic(node.right))) ||
        (insertsHtml && (node.arguments.some(ts.isSpreadElement) || !isStatic(node.arguments[1])))) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source))
      const api = writesHtml ? 'innerHTML' : 'insertAdjacentHTML'
      throw new Error('plus.js ' + (line + 1) + ' 行目の ' + api + ' は静的な文字列だけを使用してください')
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
}
