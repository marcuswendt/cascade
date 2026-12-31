/**
 * What a node's bundle can keep between cooks. A module is loaded once and its
 * nodes cook many times, so a top-level counter, memo or table can carry one
 * cook into the next. Safe are plain values and functions no function changes,
 * and tables only ever read. Everything unclear counts as changing.
 *
 * Imported only when a node is compiled.
 */
import type TypeScript from 'typescript';

type Node = TypeScript.Node;
type Expression = TypeScript.Expression;

export interface ModuleState {
  /** A variable some function changes, or hands to code that might; null when there is none. */
  readonly changes: string | null;
  /** A table or object is in reach of a function, so a file could be kept in it by a way not seen here. */
  readonly holds: boolean;
}

/** esbuild's own helpers. */
const HELPERS = /^__(?:defProp|defNormalProp|getOwnProp\w*|hasOwnProp|getProtoOf|propIsEnum|create|name|copyProps|export|toESM|toCommonJS|publicField|spreadValues|spreadProps|objRest)\d*$/;
/** Methods that change nothing and give back a new or plain value. */
const FRESH = /^(?:has|hasOwnProperty|includes|indexOf|lastIndexOf|findIndex|join|some|every|keys|test|exec|toString|charAt|charCodeAt|codePointAt|startsWith|endsWith|split|replace|replaceAll|padStart|padEnd|trim|toUpperCase|toLowerCase|toFixed|repeat|match)$/;
/** Methods that change nothing and give back what is inside. */
const INNER = /^(?:get|at|find|findLast|filter|slice|subarray|concat|flat|values|entries|toSorted|toReversed|map|flatMap|forEach|reduce)$/;
/** Calls that only read what they are given. */
const READERS = /^(?:Object\.(?:keys|values|entries|fromEntries|hasOwn|isFrozen)|JSON\.stringify|Math\.\w+|Array\.(?:from|isArray)|structuredClone|Number|String|Boolean)$/;
const PLAIN_CALLS = /^(?:Math\.\w+|Number(?:\.\w+)?|String(?:\.\w+)?|Boolean|BigInt|Symbol|parseInt|parseFloat|fileURLToPath\d*|path\d*\.(?:join|resolve|dirname|basename|extname|relative|normalize))$/;

export function moduleState(source: string, ts: typeof TypeScript): ModuleState {
  const file = ts.createSourceFile('node.mjs', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if ((file as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics?.length) return { changes: 'code that could not be read', holds: true };

  /** Every top-level name; `init` is absent for one whose value is not known. */
  const names = new Map<string, { plain: boolean; init?: Expression }>();
  let changes: string | null = null;
  let holds = false;

  const bare = (node: Expression): Expression =>
    ts.isParenthesizedExpression(node) ? bare(node.expression)
      : ts.isCallExpression(node) && node.expression.getText(file) === 'Object.freeze' && node.arguments[0] ? bare(node.arguments[0]) : node;
  const usesThis = (node: Node): boolean => node.kind === ts.SyntaxKind.ThisKeyword || !!ts.forEachChild(node, usesThis);

  /** Always a number, text, pattern or function: nothing can be put in it. */
  const isPlain = (given: Expression | undefined): boolean => {
    if (!given) return false;
    const node = bare(given);
    if (ts.isRegularExpressionLiteral(node)) return !/[gy]\w*$/.test(node.text);
    if (ts.isLiteralExpression(node) || ts.isTemplateExpression(node) || ts.isVoidExpression(node) || ts.isTypeOfExpression(node) || ts.isPrefixUnaryExpression(node)) return true;
    if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword || node.kind === ts.SyntaxKind.NullKeyword) return true;
    if (ts.isFunctionExpression(node) || ts.isArrowFunction(node)) return true;
    if (ts.isIdentifier(node)) return /^(?:undefined|NaN|Infinity)$/.test(node.text) || !!names.get(node.text)?.plain;
    if (ts.isConditionalExpression(node)) return isPlain(node.whenTrue) && isPlain(node.whenFalse);
    if (ts.isBinaryExpression(node)) {
      const by = node.operatorToken.kind;
      if (by === ts.SyntaxKind.CommaToken || (by >= ts.SyntaxKind.FirstAssignment && by <= ts.SyntaxKind.LastAssignment)) return false;
      const either = by === ts.SyntaxKind.BarBarToken || by === ts.SyntaxKind.AmpersandAmpersandToken || by === ts.SyntaxKind.QuestionQuestionToken;
      return !either || (isPlain(node.left) && isPlain(node.right));
    }
    if (ts.isPropertyAccessExpression(node)) return /^(?:Math|Number|path\d*)$/.test(node.expression.getText(file)) || node.name.text === 'length';
    return ts.isCallExpression(node) && (PLAIN_CALLS.test(node.expression.getText(file)) || (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'join'));
  };

  /** What sits `steps` inside a written-out table is all plain. */
  const plainInside = (given: Expression | undefined, steps: number): boolean => {
    if (!given) return false;
    if (isPlain(given)) return true;
    if (steps === 0) return false;
    const node = bare(given);
    if (ts.isArrayLiteralExpression(node)) return node.elements.every((item) => plainInside(item, steps - 1));
    if (ts.isNewExpression(node) && /^(?:Set|Map|\w+Array)$/.test(node.expression.getText(file))) return !node.arguments?.length || plainInside(node.arguments[0], /Map$/.test(node.expression.getText(file)) ? steps + 1 : steps);
    if (!ts.isObjectLiteralExpression(node)) return false;
    return node.properties.every((item) =>
      ts.isPropertyAssignment(item) ? plainInside(item.initializer, steps - 1)
        : ts.isShorthandPropertyAssignment(item) ? isPlain(item.name)
          : ts.isMethodDeclaration(item));
  };

  // ---- the top-level names ----

  const declare = (name: TypeScript.BindingName, init: Expression | undefined, empty: boolean): void => {
    if (ts.isIdentifier(name)) names.set(name.text, { plain: HELPERS.test(name.text) || empty || isPlain(init), ...(init ? { init } : {}) });
    else for (const item of name.elements) if (!ts.isOmittedExpression(item)) declare(item.name, undefined, init?.getText(file) === 'Math');
  };
  const collect = (node: Node): void => {
    if (ts.isFunctionDeclaration(node)) { if (node.name) names.set(node.name.text, { plain: true }); return; }
    if (ts.isClassDeclaration(node)) { if (node.name) names.set(node.name.text, { plain: !holdsStatics(node) }); return; }
    if (ts.isFunctionLike(node) || ts.isClassExpression(node)) return;
    if (ts.isVariableDeclaration(node)) {
      const init = node.initializer;
      const looped = ts.isForInStatement(node.parent.parent) || ts.isForOfStatement(node.parent.parent);
      if (init && ts.isClassExpression(init) && ts.isIdentifier(node.name)) names.set(node.name.text, { plain: !holdsStatics(init) });
      else declare(node.name, init, !init && !looped);
    }
    ts.forEachChild(node, collect);
  };
  const holdsStatics = (node: TypeScript.ClassLikeDeclaration): boolean =>
    node.members.some((item) => ts.isClassStaticBlockDeclaration(item) ||
      (ts.isPropertyDeclaration(item) && !!item.modifiers?.some((word) => word.kind === ts.SyntaxKind.StaticKeyword)));
  collect(file);

  // ---- which name a word means ----

  const declared = new Map<Node, Set<string>>();
  const bind = (name: TypeScript.BindingName | undefined, into: Set<string>): void => {
    if (!name) return;
    if (ts.isIdentifier(name)) into.add(name.text);
    else for (const item of name.elements) if (!ts.isOmittedExpression(item)) bind(item.name, into);
  };
  const namesIn = (scope: Node): Set<string> => {
    let found = declared.get(scope);
    if (found) return found;
    declared.set(scope, (found = new Set()));
    const list = (node: Node | undefined) => { if (node && ts.isVariableDeclarationList(node)) for (const item of node.declarations) bind(item.name, found!); };
    if (ts.isFunctionLike(scope)) {
      for (const item of scope.parameters) bind(item.name as TypeScript.BindingName, found);
      if (ts.isFunctionExpression(scope)) bind(scope.name, found);
    } else if (ts.isBlock(scope) || ts.isCaseOrDefaultClause(scope)) {
      for (const item of scope.statements) {
        if (ts.isVariableStatement(item)) list(item.declarationList);
        else if (ts.isFunctionDeclaration(item) || ts.isClassDeclaration(item)) bind(item.name, found);
      }
    } else if (ts.isForStatement(scope) || ts.isForInStatement(scope) || ts.isForOfStatement(scope)) list(scope.initializer);
    else if (ts.isCatchClause(scope)) bind(scope.variableDeclaration?.name, found);
    return found;
  };
  /** The nearest scope inside the module that declares `name`; undefined when it is the module's own. */
  const scopeOf = (node: Node, name: string): Node | undefined => {
    for (let at = node.parent; at && at !== file; at = at.parent) if (namesIn(at).has(name)) return at;
    return undefined;
  };

  // ---- what is done with one ----

  /** Is a place that is assigned to, plainly or by taking a value apart. */
  const isWritten = (node: Node): boolean => {
    const { parent } = node;
    if (ts.isBinaryExpression(parent)) return parent.left === node && parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
    if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) return parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken;
    if (ts.isDeleteExpression(parent)) return true;
    if (ts.isForInStatement(parent) || ts.isForOfStatement(parent)) return parent.initializer === node;
    if (ts.isPropertyAssignment(parent) ? parent.initializer === node : ts.isShorthandPropertyAssignment(parent) || ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent)) return isWritten(ts.isPropertyAssignment(parent) || ts.isShorthandPropertyAssignment(parent) || ts.isSpreadAssignment(parent) ? parent.parent : parent);
    return (ts.isArrayLiteralExpression(parent) || ts.isParenthesizedExpression(parent)) && isWritten(parent);
  };

  const followed = new Set<Node>();
  /** Whether every use of a local name for (part of) a table only reads it. */
  const readsOnly = (name: TypeScript.BindingName, init: Expression | undefined, steps: number): boolean => {
    if (plainInside(init, steps)) return true;
    if (!ts.isIdentifier(name)) return name.elements.every((item) => ts.isOmittedExpression(item) || (!item.dotDotDotToken && readsOnly(item.name, init, steps + 1)));
    if (followed.has(name)) return true;
    followed.add(name);
    const scope = scopeOf(name, name.text);
    if (!scope) return false;
    let fine = true;
    const visit = (node: Node): void => {
      if (!fine) return;
      if (ts.isIdentifier(node) && node !== name && node.text === name.text && isUse(node) && scopeOf(node, name.text) === scope) fine = reads(node, init, steps);
      ts.forEachChild(node, visit);
    };
    visit(scope);
    return fine;
  };

  /** Whether this use of a table, or of what is `steps` inside it, leaves it as it was. */
  const reads = (use: Node, init: Expression | undefined, steps: number): boolean => {
    let top = use;
    for (;;) {
      if (isWritten(top)) return false;
      const { parent } = top;
      if (ts.isParenthesizedExpression(parent)) { top = parent; continue; }
      if (ts.isElementAccessExpression(parent) && parent.argumentExpression === top) return true;
      if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === top) {
        const call = parent.parent;
        if (!ts.isCallExpression(call) || call.expression !== parent) {
          if (ts.isPropertyAccessExpression(parent) && /^(?:length|size)$/.test(parent.name.text) && !isWritten(parent)) return true;
          top = parent;
          steps += 1;
          continue;
        }
        const method = ts.isPropertyAccessExpression(parent) ? parent.name.text : '';
        if (FRESH.test(method)) return true;
        // A function written in the table itself, not one the table has by being an array or a map.
        if (!INNER.test(method)) {
          const table = init && bare(init);
          return !!table && steps === 0 && plainInside(table, 1) && !usesThis(table) &&
            (!method || (ts.isObjectLiteralExpression(table) && table.properties.some((item) => item.name?.getText(file) === method)));
        }
        // What a callback is given is part of the table too.
        for (const callback of call.arguments) {
          if (ts.isIdentifier(callback) || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) {
            if (/^(?:find|findLast|filter|map|flatMap|forEach|reduce)$/.test(method) && !plainInside(init, steps + 1)) return false;
          } else if (!callback.parameters.every((item) => readsOnly(item.name, init, steps + 1))) return false;
        }
        if (/^(?:map|flatMap|forEach|reduce)$/.test(method) && ts.isArrowFunction(call.arguments[0] ?? call) && plainInside(init, steps + 1)) return true;
        if (method === 'forEach') return true;
        if (plainInside(init, steps + 1)) return true;
        top = call;
        if (/^(?:get|at|find|findLast)$/.test(method)) steps += 1;
        continue;
      }
      break;
    }
    if (steps > 0 && plainInside(init, steps)) return true;
    const { parent } = top;
    if (ts.isExpressionStatement(parent) || ts.isTemplateSpan(parent) || ts.isTypeOfExpression(parent) || ts.isPrefixUnaryExpression(parent)) return true;
    if (ts.isIfStatement(parent) || ts.isWhileStatement(parent) || (ts.isConditionalExpression(parent) && parent.condition === top)) return true;
    if (ts.isBinaryExpression(parent)) {
      const by = parent.operatorToken.kind;
      return !(by >= ts.SyntaxKind.FirstAssignment && by <= ts.SyntaxKind.LastAssignment) && by !== ts.SyntaxKind.CommaToken &&
        by !== ts.SyntaxKind.BarBarToken && by !== ts.SyntaxKind.QuestionQuestionToken && by !== ts.SyntaxKind.AmpersandAmpersandToken;
    }
    if (ts.isVariableDeclaration(parent)) return readsOnly(parent.name, init, steps);
    if (ts.isForOfStatement(parent) || ts.isForInStatement(parent))
      return ts.isVariableDeclarationList(parent.initializer) && parent.initializer.declarations.every((item) => readsOnly(item.name, init, steps + 1));
    if (ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent)) return plainInside(init, steps + 1);
    if (ts.isCallExpression(parent)) {
      const callee = parent.expression.getText(file);
      return READERS.test(callee) && (!/^(?:Object\.(?:values|entries|fromEntries)|Array\.from)$/.test(callee) || plainInside(init, steps + 1));
    }
    return ts.isNewExpression(parent) && /^(?:Set|Map|\w+Array)$/.test(parent.expression.getText(file)) && plainInside(init, steps + 1);
  };

  /** A word that stands for the variable, not one that names a property or declares something. */
  const isUse = (node: TypeScript.Identifier): boolean => {
    const { parent } = node;
    if (ts.isShorthandPropertyAssignment(parent)) return true;
    if (ts.isBindingElement(parent) && parent.propertyName === node) return false;
    return (parent as { name?: Node }).name !== node && !ts.isExportSpecifier(parent) && !ts.isImportSpecifier(parent) && !ts.isLabeledStatement(parent) && !ts.isBreakOrContinueStatement(parent);
  };
  /** The outermost `x.a.b` a word starts. */
  const chain = (node: Node): Node => ((ts.isPropertyAccessExpression(node.parent) || ts.isElementAccessExpression(node.parent)) && node.parent.expression === node ? chain(node.parent) : node);

  const each = (inFunction: boolean) => {
    const visit = (node: Node, inside: boolean): void => {
      const within = inside || ts.isFunctionLike(node) || ts.isPropertyDeclaration(node) || ts.isClassStaticBlockDeclaration(node);
      const known = ts.isIdentifier(node) ? names.get(node.text) : undefined;
      if (known && ts.isIdentifier(node) && within === inFunction && isUse(node) && !HELPERS.test(node.text) && !scopeOf(node, node.text)) {
        // Changed or handed on as the module loads: what it was written with no longer says what is in it.
        if (!within) { if (isWritten(chain(node)) || (!known.plain && !reads(node, known.init, 0))) names.set(node.text, { plain: false }); }
        else {
          if (!known.plain) holds = true;
          if (known.plain ? isWritten(chain(node)) : !reads(node, known.init, 0)) changes ??= node.text;
        }
      }
      ts.forEachChild(node, (child) => visit(child, within));
    };
    visit(file, false);
  };
  each(false);
  each(true);
  return { changes, holds };
}
