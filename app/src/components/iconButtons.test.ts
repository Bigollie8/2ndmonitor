// Every <button> whose visible text is only a symbol needs an aria-label: a
// button takes its accessible name from its text first, so `title` alone
// leaves a screen reader announcing the glyph. Checked on the source rather
// than a render so buttons behind the native side are covered too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const SRC = fileURLToPath(new URL('..', import.meta.url));

/** Static text a JSX child can render, or null when it can't be known (a
 *  variable or call, which is assumed to be a real name). */
function staticText(node: ts.Node): string | null {
  if (ts.isJsxText(node) || ts.isStringLiteralLike(node)) return node.text;
  if (ts.isJsxExpression(node)) return node.expression ? staticText(node.expression) : '';
  if (ts.isParenthesizedExpression(node)) return staticText(node.expression);
  if (ts.isConditionalExpression(node)) return join([node.whenTrue, node.whenFalse]);
  if (ts.isJsxElement(node) || ts.isJsxFragment(node)) return join(node.children);
  if (ts.isJsxSelfClosingElement(node)) return '';
  return null;
}
function join(nodes: readonly ts.Node[]): string | null {
  const parts = nodes.map(staticText);
  return parts.includes(null) ? null : parts.join('');
}

export function unnamedButtons(source: string, file = 'x.tsx'): number[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const lines: number[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText() === 'button') {
      const named = node.openingElement.attributes.properties.some((p) => ts.isJsxAttribute(p)
        && ['aria-label', 'aria-labelledby'].includes(p.name.getText()));
      const text = join(node.children);
      if (!named && text !== null && !/[\p{L}\p{N}]/u.test(text)) {
        lines.push(sf.getLineAndCharacterOfPosition(node.getStart()).line + 1);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return lines;
}

test('the check tells symbols from words', () => {
  assert.deepEqual(unnamedButtons('<button title="Settings">⚙</button>'), [1]);
  assert.deepEqual(unnamedButtons("<button>{on ? '⏸' : '⏵'}</button>"), [1]);
  assert.deepEqual(unnamedButtons('<button aria-label="Settings">⚙</button>'), []);
  assert.deepEqual(unnamedButtons('<button>✎ <span>Edit</span></button>'), []);
  assert.deepEqual(unnamedButtons('<button>{label}</button>'), []);
});

test('no icon-only button is missing an aria-label', () => {
  const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx'));
  const bad = files.flatMap((f) => unnamedButtons(readFileSync(SRC + f, 'utf8'), f).map((l) => `${f}:${l}`));
  assert.deepEqual(bad, []);
});
