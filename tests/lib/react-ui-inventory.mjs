import { parse, parseFragment } from 'parse5';
import ts from 'typescript';

const controls = new Set(['button', 'input', 'select', 'textarea', 'dialog']);
const selectionRoles = new Set(['checkbox', 'switch', 'radio']);
const domMembers = new Set([
  'createElement', 'createElementNS', 'createTextNode', 'createDocumentFragment',
  'innerHTML', 'outerHTML', 'insertAdjacentHTML', 'replaceChildren',
  'querySelector', 'querySelectorAll', 'getElementById', 'getElementsByClassName', 'getElementsByTagName',
]);
const domHelpers = new Set(['el', 'svgEl', 'icon', 'moreButton']);
const nativeImplementations = {
  'web/ui/components/Button.tsx': ['button'],
  'web/ui/components/Input.tsx': ['input', 'radio', 'select', 'textarea'],
  'web/ui/components/Dialog.tsx': ['dialog'],
  'web/ui/components/Checkbox.tsx': ['input', 'checkbox'],
  'web/ui/components/Switch.tsx': ['switch', 'checkbox', 'radio'],
  'web/controls/checkbox.mjs': ['input', 'checkbox'],
};

const text = node => node && (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) ? node.text : undefined;
const unwrap = node => node && (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) ||
  ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) ? unwrap(node.expression) : node;
const member = node => ts.isPropertyAccessExpression(node) ? node.name.text :
  ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined;

function values(node) {
  node = unwrap(node);
  if (!node) return [];
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isJsxExpression(node)) return values(node.expression);
  if (ts.isConditionalExpression(node)) return [...values(node.whenTrue), ...values(node.whenFalse)];
  return [];
}

function markup(node) {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    return node.head.text + node.templateSpans.map(span => {
      // Preserve checkbox/switch alternatives in a single attribute without counting the tag twice.
      return values(span.expression).join('|') + span.literal.text;
    }).join('');
  }
}

export function webUiFindings(file, content, retained = false) {
  const findings = {};
  const exempt = nativeImplementations[file] ?? [];
  const add = key => { findings[key] = (findings[key] ?? 0) + 1; };
  const dom = method => { if (!retained) add('dom ' + method); };
  function control(kind) {
    if (!exempt.includes(kind)) add('control ' + kind);
  }
  function selection(type, role) {
    for (const kind of new Set([...type, ...role])) {
      if (selectionRoles.has(kind)) control(kind);
    }
  }

  function scanHtml(source, fragment) {
    const options = { sourceCodeLocationInfo: true };
    function visit(node) {
      if (node.tagName && node.sourceCodeLocation) {
        const attr = name => (node.attrs.find(item => item.name === name)?.value ?? '').split('|');
        if (controls.has(node.tagName)) control(node.tagName);
        selection(attr('type'), attr('role'));
        if (node.tagName === 'script' && !attr('src')[0] &&
            ['', 'module', 'text/javascript', 'application/javascript'].includes(attr('type')[0])) {
          scanScript(node.childNodes.map(child => child.value ?? '').join(''), ts.ScriptKind.JS);
        }
      }
      for (const child of node.childNodes ?? []) visit(child);
      if (node.content) visit(node.content);
    }
    visit(fragment ? parseFragment(source, options) : parse(source, options));
  }

  function scanScript(source, scriptKind) {
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind);
    const helpers = new Map(), namespaces = new Set();
    const aliases = [];
    function walk(node, fn) {
      fn(node);
      ts.forEachChild(node, child => walk(child, fn));
    }
    function helper(node) {
      if (!node) return undefined;
      if (ts.isIdentifier(node)) return helpers.get(node.text);
      const name = member(node);
      return name && domHelpers.has(name) && namespaces.has(text(node.expression)) ? name : undefined;
    }
    walk(ast, node => {
      if (ts.isImportDeclaration(node) && /(?:^|\/)dom\.mjs$/.test(text(node.moduleSpecifier))) {
        const bindings = node.importClause?.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
        if (bindings && ts.isNamedImports(bindings)) {
          for (const binding of bindings.elements) {
            const name = (binding.propertyName ?? binding.name).text;
            if (domHelpers.has(name)) helpers.set(binding.name.text, name);
          }
        }
      }
      if (file === 'web/dom.mjs' && ts.isFunctionDeclaration(node) && domHelpers.has(text(node.name))) {
        helpers.set(node.name.text, node.name.text);
      }
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) aliases.push(node);
    });
    for (const { name, initializer } of aliases) {
      const kind = helper(unwrap(initializer));
      if (kind) helpers.set(name.text, kind);
    }

    const isCommandLayer = file === 'web/transport.mjs' || file.startsWith('web/ui/data/');
    walk(ast, node => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = text(node.tagName);
        const attr = name => node.attributes.properties.flatMap(item =>
          ts.isJsxAttribute(item) && text(item.name) === name ? values(item.initializer) : []);
        if (controls.has(tag)) control(tag);
        // The markup declares the widget's semantics even if its component is imported under an alias.
        selection(attr('type'), attr('role'));
        if (node.attributes.properties.some(item => ts.isJsxAttribute(item) && text(item.name) === 'dangerouslySetInnerHTML')) {
          dom('dangerouslySetInnerHTML');
        }
      }

      if (ts.isCallExpression(node)) {
        const callee = unwrap(node.expression);
        const method = member(callee);
        const kind = helper(callee);
        if (kind) dom(kind);
        if (kind === 'el' || method === 'createElement' || method === 'createElementNS') {
          const tags = values(node.arguments[method === 'createElementNS' ? 1 : 0]);
          for (const tag of new Set(tags)) if (controls.has(tag)) control(tag);
        }
        if (method === 'setAttribute' || method === 'setAttributeNS') {
          const index = method === 'setAttributeNS' ? 1 : 0;
          const attr = text(node.arguments[index]);
          if (attr === 'type' || attr === 'role') selection(values(node.arguments[index + 1]), []);
        }
      }

      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const name = member(node);
        if (domMembers.has(name) && !(file === 'web/controls/checkbox.mjs' && name === 'createElement')) dom(name);
        // Count access, including taking a reference before calling it.
        if (name === 'cmd' && !isCommandLayer) add('command injected');
        if (text(node.expression) === 'document' && ['body', 'head', 'documentElement'].includes(name)) dom('document.' + name);
      }
      if (ts.isBindingElement(node)) {
        const name = text(node.propertyName ?? node.name);
        if (domMembers.has(name)) dom(name);
        if (name === 'cmd' && !isCommandLayer && ts.isObjectBindingPattern(node.parent)) add('command injected');
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ['type', 'role'].includes(member(node.left))) {
        selection(values(node.right), []);
      }

      const html = markup(node);
      if (html && /^\s*<(?:[a-z]|!doctype|!--)/i.test(html) &&
          !ts.isImportDeclaration(node.parent) && !ts.isJsxAttribute(node.parent)) scanHtml(html, true);
    });
  }

  if (file.endsWith('.html')) scanHtml(content, false);
  else scanScript(content, /\.(?:jsx|tsx)$/.test(file) ? ts.ScriptKind.TSX : undefined);
  return findings;
}
