/**
 * Copy lint: user facing text never contains hyphens, en dashes or em dashes.
 * Scans JSX text, string literals for user facing props, prose string literals,
 * every literal in lib/copy/*.ts and user facing fields in seed/*.json.
 * Run with: npm run lint:copy (exits 1 when anything is found).
 *
 * Identifier like values (all lowercase, hyphenated) are only skipped outside user facing spots.
 * For a genuine slug in a user facing spot, add a line comment containing copy-lint-ignore on the
 * same line or the line above (in JSX, a braced block comment on the line above works too).
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

export type Finding = { line: number; text: string };
export type Options = { allLiterals?: boolean };

const USER_FACING_PROPS = new Set([
  "title",
  "description",
  "label",
  "placeholder",
  "aria-label",
  "children",
  "alt",
  "heading",
  "subtitle",
  "text",
  "message",
  "tooltip",
]);
const STRICT_KEYS = new Set([
  "title",
  "description",
  "message",
  "text",
  "label",
  "lines",
  "heading",
  "subtitle",
  "error",
]);
const UTILITY_WORDS = new Set([
  "flex", "grid", "block", "inline", "hidden", "relative", "absolute", "fixed", "sticky",
  "italic", "underline", "truncate", "border", "rounded", "shadow", "container", "static",
  "contents", "table", "transform", "transition", "uppercase", "lowercase", "capitalize",
  "antialiased", "grow", "shrink", "resize", "visible", "invisible", "ring", "outline", "blur",
]);
const CLASS_HELPERS = new Set(["cn", "clsx", "cva", "twMerge"]);
const SEED_FIELDS = new Set(["title", "text", "lines", "message", "question"]);
const IGNORE_MARK = "copy-lint-ignore";
const DASH_ANY = /[-–—]/;
const LONG_DASH = /[–—]/;
const IDENTIFIER = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const HEADER_LIKE = /^[A-Z][A-Za-z0-9]*(-[A-Za-z0-9]+)+(:|$)/;
const CODE_TOKEN = /^[a-z0-9:;/._\[\]%()#,!@*&>+=~'"-]+$/;

function hasUserDash(value: string, strict: boolean): boolean {
  if (!DASH_ANY.test(value)) return false;
  if (value.includes("var(--")) return false;
  if (LONG_DASH.test(value)) return true;
  if (strict) return true;
  if (IDENTIFIER.test(value)) return false;
  if (!/\s/.test(value)) return false;
  if (HEADER_LIKE.test(value)) return false;
  const tokens = value.split(/\s+/).filter(Boolean);
  // A class list or code string: every token is code-like and is either hyphenated between
  // alphanumerics or a known single word utility. A standalone dash or a plain word is prose.
  const looksLikeCode = tokens.every(
    (t) => CODE_TOKEN.test(t) && (/[a-z0-9]-[a-z0-9]/i.test(t) || UTILITY_WORDS.has(t) || /[:=/]/.test(t)),
  );
  return !looksLikeCode;
}

/** True when the literal sits where only user facing copy lives: a JSX child or a copy property value. */
function isStrictContext(node: ts.Node): boolean {
  let n: ts.Node = node;
  if (ts.isTemplateHead(n)) n = n.parent;
  else if (ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) n = n.parent.parent;
  const p = n.parent;
  if (!p) return false;
  if (ts.isJsxExpression(p)) return ts.isJsxElement(p.parent) || ts.isJsxFragment(p.parent);
  if (ts.isPropertyAssignment(p) && p.initializer === n) {
    return (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && STRICT_KEYS.has(p.name.text);
  }
  return false;
}

function enclosingAttribute(node: ts.Node): ts.JsxAttribute | undefined {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isJsxAttribute(n)) return n;
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isSourceFile(n)) return undefined;
  }
  return undefined;
}

function insideClassHelper(node: ts.Node): boolean {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && CLASS_HELPERS.has(n.expression.text)) {
      return true;
    }
    if (ts.isStatement(n)) return false;
  }
  return false;
}

function isModuleOrCodePosition(node: ts.Node): boolean {
  const p = node.parent;
  if (!p) return false;
  if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isExternalModuleReference(p)) return true;
  if (ts.isLiteralTypeNode(p) || ts.isImportTypeNode(p)) return true;
  if (ts.isExpressionStatement(p)) return true; // "use client"
  if (ts.isElementAccessExpression(p) || ts.isCaseClause(p)) return true;
  if (ts.isPropertyAssignment(p) && p.name === node) return true;
  if (ts.isCallExpression(p) && ts.isIdentifier(p.expression) && p.expression.text === "require") return true;
  if (ts.isCallExpression(p) && p.expression.kind === ts.SyntaxKind.ImportKeyword) return true;
  if (ts.isBinaryExpression(p) && [
    ts.SyntaxKind.EqualsEqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsEqualsToken,
    ts.SyntaxKind.EqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsToken,
  ].includes(p.operatorToken.kind)) return true;
  return false;
}

export function findDashes(source: string, options: Options = {}): Finding[] {
  const sf = ts.createSourceFile("input.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const findings: Finding[] = [];
  const sourceLines = source.split("\n");
  const add = (node: ts.Node, text: string) => {
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    const here = sourceLines[line] ?? "";
    const above = sourceLines[line - 1] ?? "";
    if (here.includes(IGNORE_MARK) || above.includes(IGNORE_MARK)) return;
    findings.push({ line: line + 1, text: text.trim() });
  };
  const strict = options.allLiterals === true;

  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) {
      if (node.text.trim() && DASH_ANY.test(node.text)) add(node, node.text);
    } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (!isModuleOrCodePosition(node) && !insideClassHelper(node)) {
        const attr = enclosingAttribute(node);
        if (attr) {
          if (USER_FACING_PROPS.has(attr.name.getText(sf)) && hasUserDash(node.text, true)) add(node, node.text);
        } else if (hasUserDash(node.text, strict || isStrictContext(node))) {
          add(node, node.text);
        }
      }
    } else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      const attr = enclosingAttribute(node);
      const ok = attr ? USER_FACING_PROPS.has(attr.name.getText(sf)) : true;
      if (ok && !insideClassHelper(node) && hasUserDash(node.text, attr ? true : strict || isStrictContext(node))) add(node, node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return findings;
}

export function findSeedDashes(json: string): Finding[] {
  const findings: Finding[] = [];
  const lines = json.split("\n");
  const lineOf = (needle: string) => {
    const i = lines.findIndex((l) => l.includes(JSON.stringify(needle)));
    return i >= 0 ? i + 1 : 1;
  };
  const walk = (value: unknown, key?: string) => {
    if (typeof value === "string") {
      if (key && SEED_FIELDS.has(key) && DASH_ANY.test(value)) findings.push({ line: lineOf(value), text: value });
    } else if (Array.isArray(value)) {
      value.forEach((v) => walk(v, key));
    } else if (value && typeof value === "object") {
      for (const [k, v] of Object.entries(value)) walk(v, k);
    }
  };
  walk(JSON.parse(json));
  return findings;
}

function listFiles(dir: string, exts: string[]): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "generated" || entry.name === "node_modules") continue;
      out.push(...listFiles(full, exts));
    } else if (exts.some((e) => entry.name.endsWith(e))) out.push(full);
  }
  return out;
}

export function runCli(root = process.cwd()): number {
  let total = 0;
  const report = (file: string, findings: Finding[]) => {
    for (const f of findings) {
      total++;
      console.error(`${path.relative(root, file)}:${f.line}  ${f.text}`);
    }
  };
  const copyDir = path.join(root, "lib", "copy");
  for (const dir of ["app", "components", "lib/copy"]) {
    for (const file of listFiles(path.join(root, dir), [".ts", ".tsx"])) {
      const inCopy = file.startsWith(copyDir);
      report(file, findDashes(fs.readFileSync(file, "utf8"), { allLiterals: inCopy }));
    }
  }
  for (const file of listFiles(path.join(root, "seed"), [".json"])) {
    report(file, findSeedDashes(fs.readFileSync(file, "utf8")));
  }
  if (total > 0) console.error(`Copy lint: ${total} finding(s). Rephrase with commas, colons or periods.`);
  return total > 0 ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(typeof __filename !== "undefined" ? __filename : "")) {
  process.exit(runCli());
}
