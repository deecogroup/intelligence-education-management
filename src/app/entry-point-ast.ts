import path from "node:path";
import ts from "typescript";

// Reads an entry-point file with the TypeScript parser (no regex), for entry-points.test.ts
// (issue #62). A session check counts only when all of these hold:
// - it is a call of the real check, imported from the real auth module (@/lib/auth, ...; an
//   alias or a namespace import is fine, another module or a local declaration of the same name
//   is not);
// - it runs unconditionally and first: a top-level statement of the handler body (expression,
//   variable initializer or return), or of the callback body passed to a known wrapper
//   (handleStaffRoute / handleStaffAction), or of a top-level helper function that the handler
//   calls that way; never inside if/try/&&/?:/catch;
// - it is awaited (or returned, or the expression body of an arrow): an async check that is not
//   awaited gates nothing;
// - it is first: nothing before it calls a function, constructs an object, uses a tagged template,
//   awaits or returns (also inside expressions, loops, initializers and earlier arguments). Only
//   the pure calls in PURE_CALLS / PURE_NEW may come before. It is not followed by .catch()/.then()
//   and not wrapped in a helper that may swallow it;
// - the function that holds it is not reassigned.
// A string literal, a comment, an import, or a helper nothing calls does not count.
export type EntryPoint = { name: string; node: ts.Node };

const ROUTE_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);

export function parse(source: string, fileName = "file.tsx"): ts.SourceFile {
  return ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}

/** Where each check may be imported from (alias paths, without extension or /index). */
const AUTH = ["@/lib/auth", "@/lib/auth/current"];
const PORTAL = ["@/lib/auth/portal", "@/lib/auth/portal/current"];
const ADMIN = ["@/lib/auth/admin/require"];
const PERMISSIONS = ["@/lib/permissions", "@/lib/permissions/entry"];
export const CHECK_MODULES: Record<string, readonly string[]> = {
  requireStaff: AUTH,
  requireStaffRoute: AUTH,
  requirePortal: PORTAL,
  requireAdmin: ADMIN,
  requireAdminHost: ADMIN,
};
/** Wrappers whose callback body counts as the handler body. */
export const WRAPPER_MODULES: Record<string, readonly string[]> = {
  handleStaffRoute: PERMISSIONS,
  handleStaffAction: PERMISSIONS,
};

const isFunctionLike = (n: ts.Node): n is ts.FunctionLikeDeclaration =>
  ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n);

function unwrap(e: ts.Expression): ts.Expression {
  let cur = e;
  while (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur) || ts.isSatisfiesExpression(cur) || ts.isNonNullExpression(cur)) {
    cur = cur.expression;
  }
  return cur;
}

const hasExportModifier = (n: ts.Node) => ts.canHaveModifiers(n) && (ts.getModifiers(n) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
const hasDefaultModifier = (n: ts.Node) => ts.canHaveModifiers(n) && (ts.getModifiers(n) ?? []).some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);

function bindingNames(name: ts.BindingName, out: string[] = []): string[] {
  if (ts.isIdentifier(name)) out.push(name.text);
  else for (const el of name.elements) if (ts.isBindingElement(el)) bindingNames(el.name, out);
  return out;
}

/** Identifiers written by an assignment target: `x`, `[a, b]`, `{ a, b: c, ...d }`, with defaults. */
function targetNames(t: ts.Expression, out: Set<string>): void {
  const e = unwrap(t);
  if (ts.isIdentifier(e)) out.add(e.text);
  else if (ts.isArrayLiteralExpression(e)) {
    for (const el of e.elements) targetNames(ts.isSpreadElement(el) ? el.expression : el, out);
  } else if (ts.isObjectLiteralExpression(e)) {
    for (const p of e.properties) {
      if (ts.isShorthandPropertyAssignment(p)) out.add(p.name.text);
      else if (ts.isPropertyAssignment(p)) targetNames(p.initializer, out);
      else if (ts.isSpreadAssignment(p)) targetNames(p.expression, out);
    }
  } else if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken) targetNames(e.left, out);
}

/** Names assigned after their declaration (`x = ...`, `[x] = ...`, `x++`, `for (x of ...)`), anywhere in the file. */
function reassignedNames(sf: ts.SourceFile): Set<string> {
  const out = new Set<string>();
  const visit = (n: ts.Node) => {
    if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      targetNames(n.left, out);
    }
    if ((ts.isForOfStatement(n) || ts.isForInStatement(n)) && !ts.isVariableDeclarationList(n.initializer)) targetNames(n.initializer, out);
    if (
      (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) &&
      (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)
    ) {
      targetNames(n.operand, out);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/**
 * Functions declared at the top level of the file by name (`function f`, `const f = () =>`),
 * never reassigned. Nested declarations are not included: a nested function of the same name is
 * a different function.
 */
function topFunctionsByName(sf: ts.SourceFile): Map<string, ts.Node> {
  const reassigned = reassignedNames(sf);
  const map = new Map<string, ts.Node>();
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name && st.body && !reassigned.has(st.name.text)) map.set(st.name.text, st);
    if (ts.isVariableStatement(st) && (st.declarationList.flags & ts.NodeFlags.Const) !== 0) {
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !d.initializer || reassigned.has(d.name.text)) continue;
        const init = unwrap(d.initializer);
        if (isFunctionLike(init)) map.set(d.name.text, init);
      }
    }
  }
  return map;
}

/** `"use server"` as a directive of the file (first statements, string literal expression). */
export function hasUseServerDirective(sf: ts.SourceFile): boolean {
  for (const st of sf.statements) {
    if (!ts.isExpressionStatement(st) || !ts.isStringLiteral(st.expression)) return false;
    if (st.expression.text === "use server") return true;
  }
  return false;
}

/** Functions with a function-level `"use server"` directive (inline Server Actions). */
export function inlineServerFunctions(sf: ts.SourceFile): ts.FunctionLikeDeclaration[] {
  const out: ts.FunctionLikeDeclaration[] = [];
  const visit = (n: ts.Node) => {
    if (isFunctionLike(n) && n.body && ts.isBlock(n.body)) {
      for (const st of n.body.statements) {
        if (!ts.isExpressionStatement(st) || !ts.isStringLiteral(st.expression)) break;
        if (st.expression.text === "use server") {
          out.push(n);
          break;
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/**
 * The exported values of a file: [name, function node or null]. null means the export is not
 * a function we can read (a re-export from another module, a constant, a `let`/`var` that may
 * be reassigned), which the test reports instead of passing silently. Type-only exports are skipped.
 */
export function exportedValues(sf: ts.SourceFile): { name: string; fn: ts.Node | null }[] {
  const byName = topFunctionsByName(sf);
  const reassigned = reassignedNames(sf);
  const out: { name: string; fn: ts.Node | null }[] = [];
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && hasExportModifier(st)) {
      const name = hasDefaultModifier(st) ? "default" : (st.name?.text ?? "default");
      out.push({ name, fn: st.body && !reassigned.has(name) ? st : null });
    } else if (ts.isVariableStatement(st) && hasExportModifier(st)) {
      const isConst = (st.declarationList.flags & ts.NodeFlags.Const) !== 0;
      for (const d of st.declarationList.declarations) {
        const init = d.initializer ? unwrap(d.initializer) : null;
        const name = ts.isIdentifier(d.name) ? d.name.text : "<pattern>";
        const fn =
          !isConst || reassigned.has(name)
            ? null
            : init && isFunctionLike(init)
              ? init
              : init && ts.isIdentifier(init)
                ? (byName.get(init.text) ?? null)
                : null;
        out.push({ name, fn });
      }
    } else if (ts.isExportAssignment(st)) {
      const e = unwrap(st.expression);
      out.push({
        name: "default",
        fn: isFunctionLike(e) ? e : ts.isIdentifier(e) ? (byName.get(e.text) ?? null) : null,
      });
    } else if (ts.isExportDeclaration(st) && !st.isTypeOnly) {
      if (st.exportClause && ts.isNamedExports(st.exportClause)) {
        for (const spec of st.exportClause.elements) {
          if (spec.isTypeOnly) continue;
          const local = (spec.propertyName ?? spec.name).text;
          out.push({
            name: spec.name.text,
            fn: st.moduleSpecifier ? null : (byName.get(local) ?? null),
          });
        }
      } else {
        out.push({ name: "*", fn: null });
      }
    }
  }
  return out;
}

/** The HTTP method handlers a route.ts exports. Other exports (`dynamic`, ...) are config. */
export function routeHandlers(sf: ts.SourceFile): { name: string; fn: ts.Node | null }[] {
  return exportedValues(sf).filter((e) => ROUTE_METHODS.has(e.name) || e.name === "*");
}

/** `./current` inside src/lib/auth becomes `@/lib/auth/current`; `/index` and extensions dropped. */
function normalizeModule(spec: string, fileName: string): string {
  let m = spec;
  if (m.startsWith(".")) {
    const norm = fileName.split(path.sep).join("/");
    const i = norm.lastIndexOf("/src/");
    if (i < 0) return m;
    m = "@/" + path.posix.relative("/src", path.posix.resolve(path.posix.dirname(norm.slice(i)), m)).replace(/^\//, "");
  }
  return m.replace(/\.(tsx?|jsx?)$/, "").replace(/\/index$/, "");
}

type ImportRef = { module: string; imported: string };

class Resolver {
  private imports = new Map<string, { module: string; imported: string | "*" }>();
  private top = new Set<string>();
  readonly functions: Map<string, ts.Node>;
  constructor(
    readonly sf: ts.SourceFile,
    private checks: ReadonlySet<string>,
  ) {
    this.functions = topFunctionsByName(sf);
    for (const st of sf.statements) {
      if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier) && st.importClause && !st.importClause.isTypeOnly) {
        const mod = normalizeModule(st.moduleSpecifier.text, sf.fileName);
        const nb = st.importClause.namedBindings;
        if (nb && ts.isNamespaceImport(nb)) this.imports.set(nb.name.text, { module: mod, imported: "*" });
        else if (nb && ts.isNamedImports(nb)) {
          for (const el of nb.elements)
            if (!el.isTypeOnly)
              this.imports.set(el.name.text, {
                module: mod,
                imported: (el.propertyName ?? el.name).text,
              });
        }
      } else if (ts.isFunctionDeclaration(st) && st.name) this.top.add(st.name.text);
      else if (ts.isClassDeclaration(st) && st.name) this.top.add(st.name.text);
      else if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) bindingNames(d.name).forEach((x) => this.top.add(x));
    }
  }

  /** Whether `name` at `from` is declared in a scope between `from` and the file (shadowed). */
  private declaredLocally(from: ts.Node, name: string): boolean {
    for (let n: ts.Node | undefined = from.parent; n && !ts.isSourceFile(n); n = n.parent) {
      if (isFunctionLike(n)) {
        if (n.parameters.some((p) => bindingNames(p.name).includes(name))) return true;
        if (ts.isFunctionExpression(n) && n.name?.text === name) return true;
      }
      if (ts.isCatchClause(n) && n.variableDeclaration && bindingNames(n.variableDeclaration.name).includes(name)) return true;
      if ((ts.isForStatement(n) || ts.isForOfStatement(n) || ts.isForInStatement(n)) && n.initializer && ts.isVariableDeclarationList(n.initializer)) {
        if (n.initializer.declarations.some((d) => bindingNames(d.name).includes(name))) return true;
      }
      if (ts.isBlock(n) || ts.isCaseBlock(n) || ts.isModuleBlock(n)) {
        const stmts = ts.isCaseBlock(n) ? n.clauses.flatMap((c) => [...c.statements]) : [...n.statements];
        for (const st of stmts) {
          if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name?.text === name) return true;
          if (ts.isVariableStatement(st) && st.declarationList.declarations.some((d) => bindingNames(d.name).includes(name))) return true;
        }
      }
    }
    return false;
  }

  /** The import behind a callee (`f`, or `ns.f` for a namespace import), when not shadowed. */
  importOf(callee: ts.Expression): ImportRef | null {
    const c = unwrap(callee);
    if (ts.isIdentifier(c)) {
      const imp = this.imports.get(c.text);
      if (!imp || imp.imported === "*" || this.top.has(c.text) || this.declaredLocally(c, c.text)) return null;
      return { module: imp.module, imported: imp.imported };
    }
    if (ts.isPropertyAccessExpression(c) && ts.isIdentifier(c.expression)) {
      const imp = this.imports.get(c.expression.text);
      if (!imp || imp.imported !== "*" || this.top.has(c.expression.text) || this.declaredLocally(c.expression, c.expression.text)) return null;
      return { module: imp.module, imported: c.name.text };
    }
    return null;
  }

  isCheck(callee: ts.Expression): boolean {
    const ref = this.importOf(callee);
    return !!ref && this.checks.has(ref.imported) && !!CHECK_MODULES[ref.imported]?.includes(ref.module);
  }

  isWrapper(callee: ts.Expression): boolean {
    const ref = this.importOf(callee);
    return !!ref && !!WRAPPER_MODULES[ref.imported]?.includes(ref.module);
  }

  /** A top-level helper function called by name (not shadowed, not an import). */
  helperOf(callee: ts.Expression): ts.Node | null {
    const c = unwrap(callee);
    if (!ts.isIdentifier(c) || this.imports.has(c.text) || this.declaredLocally(c, c.text)) return null;
    return this.functions.get(c.text) ?? null;
  }

  private seen = new Set<ts.Node>();

  /** Whether running the function runs a check first, unconditionally. */
  fnChecksFirst(fn: ts.Node): boolean {
    if (!isFunctionLike(fn) || !fn.body || this.seen.has(fn)) return false;
    this.seen.add(fn);
    try {
      return ts.isBlock(fn.body) ? this.blockChecksFirst(fn.body) : this.evalsCheck(fn.body, true);
    } finally {
      this.seen.delete(fn);
    }
  }

  private blockChecksFirst(block: ts.Block): boolean {
    for (const st of block.statements) {
      if (ts.isExpressionStatement(st)) {
        if (ts.isStringLiteral(st.expression)) continue; // directive
        if (this.evalsCheck(st.expression, false)) return true;
        if (hasEffect(st.expression)) return false;
      } else if (ts.isReturnStatement(st)) {
        return !!st.expression && this.evalsCheck(st.expression, true);
      } else if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (!d.initializer) continue;
          if (this.evalsCheck(d.initializer, false)) return true;
          if (hasEffect(d.initializer)) return false;
        }
      } else if (hasEffect(st)) return false;
    }
    return false;
  }

  /**
   * The expression runs a check first and the check counts: `counts` is true when the value is
   * awaited or returned (set by `await`, a `return`, or an arrow expression body). A check, helper
   * or wrapper that is not awaited gates nothing, because they are async. Everything evaluated
   * before it (callee, earlier arguments) must be free of effects.
   */
  evalsCheck(expr: ts.Expression, counts: boolean): boolean {
    const e = unwrap(expr);
    if (ts.isAwaitExpression(e)) return this.evalsCheck(e.expression, true);
    if (!ts.isCallExpression(e) || hasEffect(e.expression)) return false;
    for (const arg of e.arguments) {
      const a = unwrap(arg);
      if (isFunctionLike(a)) {
        if (counts && this.isWrapper(e.expression) && this.fnChecksFirst(a)) return true;
        continue; // any other callback may never run
      }
      if (this.evalsCheck(a, false)) return true;
      if (hasEffect(a)) return false;
    }
    if (!counts) return false;
    if (this.isCheck(e.expression)) return true;
    const helper = this.helperOf(e.expression);
    return !!helper && this.fnChecksFirst(helper);
  }

  /** Any real check call anywhere in the file (for pages, where Server Components below do the loading). */
  callsAnywhere(): boolean {
    let found = false;
    const visit = (n: ts.Node) => {
      if (found) return;
      if (ts.isCallExpression(n) && this.isCheck(n.expression)) found = true;
      else ts.forEachChild(n, visit);
    };
    visit(this.sf);
    return found;
  }
}

/** Calls that have no effect, so they may come before the check (a pure parse of an input). */
const PURE_CALLS = new Set(["parse", "Number", "String", "Boolean", "parseInt", "parseFloat"]);
const PURE_NEW = new Set(["Error", "TypeError", "RangeError"]);

/**
 * Whether evaluating the node may do something before a check: any call (except PURE_CALLS), `new`
 * (except PURE_NEW), tagged template, await, yield or return. Nested functions do not run here.
 */
function hasEffect(n: ts.Node): boolean {
  if (isFunctionLike(n) || ts.isClassDeclaration(n) || ts.isClassExpression(n)) return false;
  if (ts.isAwaitExpression(n) || ts.isReturnStatement(n) || ts.isYieldExpression(n) || ts.isTaggedTemplateExpression(n)) return true;
  if (ts.isForOfStatement(n) && n.awaitModifier) return true;
  if (ts.isCallExpression(n)) {
    const c = unwrap(n.expression);
    if (!(ts.isIdentifier(c) && PURE_CALLS.has(c.text))) return true;
  }
  if (ts.isNewExpression(n)) {
    const c = unwrap(n.expression);
    if (!(ts.isIdentifier(c) && PURE_NEW.has(c.text))) return true;
  }
  let found = false;
  ts.forEachChild(n, (c) => {
    if (!found && hasEffect(c)) found = true;
  });
  return found;
}

/**
 * Whether running `fn` (a function-like node of `sf`) calls one of `checks` (real export names,
 * e.g. "requireStaff") unconditionally, first, from the real module. See the header.
 */
export function callsAny(sf: ts.SourceFile, fn: ts.Node, checks: ReadonlySet<string>): boolean {
  return new Resolver(sf, checks).fnChecksFirst(fn);
}

/** Whether the file calls a real check anywhere (for pages). */
export function fileCallsCheck(sf: ts.SourceFile, checks: ReadonlySet<string>): boolean {
  return new Resolver(sf, checks).callsAnywhere();
}

/** `!isSameOriginRequest(...)`, also inside `||` / parentheses (e.g. `!a || !isSameOriginRequest(h)`). */
function isNegatedOriginCheck(e: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(e)) return isNegatedOriginCheck(e.expression);
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
    return isNegatedOriginCheck(e.left) || isNegatedOriginCheck(e.right);
  }
  if (!ts.isPrefixUnaryExpression(e) || e.operator !== ts.SyntaxKind.ExclamationToken) return false;
  let inner: ts.Expression = e.operand;
  while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
  return ts.isCallExpression(inner) && ts.isIdentifier(inner.expression) && inner.expression.text === "isSameOriginRequest";
}

const exits = (s: ts.Statement): boolean =>
  ts.isReturnStatement(s) || ts.isThrowStatement(s) || (ts.isBlock(s) && s.statements.some(exits));

/**
 * Whether `fn` refuses a request with a foreign Origin: an `if (!isSameOriginRequest(...))` whose
 * branch returns or throws, or a call of importJobRoute with an options literal that has
 * `mutating: true` (the helper does the check). A mention in a string or a comment, or a call
 * whose result is ignored, does not count.
 */
export function refusesForeignOrigin(fn: ts.Node): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isIfStatement(n) && isNegatedOriginCheck(n.expression) && exits(n.thenStatement)) {
      found = true;
      return;
    }
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "importJobRoute") {
      for (const a of n.arguments) {
        if (!ts.isObjectLiteralExpression(a)) continue;
        for (const p of a.properties) {
          if (ts.isPropertyAssignment(p) && p.name.getText() === "mutating" && p.initializer.kind === ts.SyntaxKind.TrueKeyword) found = true;
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(fn);
  return found;
}
