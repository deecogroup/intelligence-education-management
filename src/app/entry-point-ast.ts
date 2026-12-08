import ts from "typescript";

// Reads an entry-point file with the TypeScript parser (no regex), for entry-points.test.ts
// (issue #62). A session check counts only when it is an actual call that the exported
// handler runs: in its own body, in a function passed to a call (handleStaffRoute(request,
// async () => ...)), or in a function of the same file that the handler calls (followed
// through any number of steps). A string literal, a comment, an import, or a helper that
// nothing calls does not count.

export type EntryPoint = { name: string; node: ts.Node };

const ROUTE_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);

export function parse(source: string, fileName = "file.tsx"): ts.SourceFile {
  return ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}

/** `"use server"` as a directive of the file (first statements, string literal expression). */
export function hasUseServerDirective(sf: ts.SourceFile): boolean {
  for (const st of sf.statements) {
    if (!ts.isExpressionStatement(st) || !ts.isStringLiteral(st.expression)) return false;
    if (st.expression.text === "use server") return true;
  }
  return false;
}

const isFunctionLike = (n: ts.Node): n is ts.FunctionLikeDeclaration =>
  ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n);

/** Every function declared anywhere in the file by name (`function f`, `const f = () =>`). */
function functionsByName(sf: ts.SourceFile): Map<string, ts.Node> {
  const map = new Map<string, ts.Node>();
  const visit = (n: ts.Node) => {
    if (ts.isFunctionDeclaration(n) && n.name && n.body) map.set(n.name.text, n);
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) {
      const init = unwrap(n.initializer);
      if (isFunctionLike(init)) map.set(n.name.text, init);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return map;
}

function unwrap(e: ts.Expression): ts.Expression {
  let cur = e;
  while (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur) || ts.isSatisfiesExpression(cur) || ts.isNonNullExpression(cur)) {
    cur = cur.expression;
  }
  return cur;
}

const hasExportModifier = (n: ts.Node) =>
  ts.canHaveModifiers(n) && (ts.getModifiers(n) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
const hasDefaultModifier = (n: ts.Node) =>
  ts.canHaveModifiers(n) && (ts.getModifiers(n) ?? []).some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);

/**
 * The exported values of a file: [name, function node or null]. null means the export is not
 * a function we can read (a re-export from another module, a constant), which the test
 * reports instead of passing silently. Type-only exports are skipped.
 */
export function exportedValues(sf: ts.SourceFile): { name: string; fn: ts.Node | null }[] {
  const byName = functionsByName(sf);
  const out: { name: string; fn: ts.Node | null }[] = [];
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && hasExportModifier(st)) {
      out.push({ name: hasDefaultModifier(st) ? "default" : (st.name?.text ?? "default"), fn: st.body ? st : null });
    } else if (ts.isVariableStatement(st) && hasExportModifier(st)) {
      for (const d of st.declarationList.declarations) {
        const init = d.initializer ? unwrap(d.initializer) : null;
        const name = ts.isIdentifier(d.name) ? d.name.text : "<pattern>";
        out.push({ name, fn: init && isFunctionLike(init) ? init : init && ts.isIdentifier(init) ? (byName.get(init.text) ?? null) : null });
      }
    } else if (ts.isExportAssignment(st)) {
      const e = unwrap(st.expression);
      out.push({ name: "default", fn: isFunctionLike(e) ? e : ts.isIdentifier(e) ? (byName.get(e.text) ?? null) : null });
    } else if (ts.isExportDeclaration(st) && !st.isTypeOnly) {
      if (st.exportClause && ts.isNamedExports(st.exportClause)) {
        for (const spec of st.exportClause.elements) {
          if (spec.isTypeOnly) continue;
          const local = (spec.propertyName ?? spec.name).text;
          out.push({ name: spec.name.text, fn: st.moduleSpecifier ? null : (byName.get(local) ?? null) });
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

/**
 * Whether running `fn` calls one of `checks` (identifier calls such as `requireStaff()`).
 * `fn` is a function-like node from the same file `sf`.
 */
export function callsAny(sf: ts.SourceFile, fn: ts.Node, checks: ReadonlySet<string>): boolean {
  const byName = functionsByName(sf);
  const seen = new Set<ts.Node>();

  const run = (node: ts.Node): boolean => {
    if (seen.has(node)) return false;
    seen.add(node);
    const body = isFunctionLike(node) ? node.body : node;
    return body ? scan(body) : false;
  };

  const scan = (n: ts.Node): boolean => {
    if (isFunctionLike(n) && !isInvokedHere(n)) return false;
    if (ts.isCallExpression(n)) {
      const callee = unwrap(n.expression);
      if (ts.isIdentifier(callee)) {
        if (checks.has(callee.text)) return true;
        const target = byName.get(callee.text);
        if (target && run(target)) return true;
      }
    }
    let found = false;
    ts.forEachChild(n, (c) => {
      if (!found && scan(c)) found = true;
    });
    return found;
  };

  // A function written inside the body runs only when it is passed to a call or called on the
  // spot (an immediately invoked function); a function assigned to a name runs when that name
  // is called (followed through byName above), not by being declared.
  const isInvokedHere = (f: ts.Node): boolean => {
    const parent = f.parent;
    if (!parent) return false;
    let p: ts.Node = parent;
    while (ts.isParenthesizedExpression(p) && p.parent) p = p.parent;
    return ts.isCallExpression(p);
  };

  return isFunctionLike(fn) ? (fn.body ? scan(fn.body) : false) : run(fn);
}
