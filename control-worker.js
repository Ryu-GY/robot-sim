let waiters = new Map();
let next = 1;
let active = false;

function ask(name, args) {
  if (!active) return Promise.reject(Error("Execution stopped"));
  return new Promise((resolve, reject) => {
    const id = next++;
    waiters.set(id, { resolve, reject });
    postMessage({ type: "command", id, name, args });
  });
}

function logArgs(args) {
  postMessage({
    type: "log",
    message: args.map(value => {
      if (typeof value === "string") return value;
      try { return JSON.stringify(value); } catch (_) { return String(value); }
    }).join(" ")
  });
}

// ---- Python-subset interpreter used by the ROS 2 and Python modes ----
// Supports variables, tuple unpacking, if/elif/else, while, for-in, break/continue,
// def/return, classes with inheritance and super(), lists, tuples, dicts, slices,
// f-strings and common built-ins. "await" is accepted and ignored.

const KEYWORDS = new Set(["if", "elif", "else", "while", "for", "in", "not", "and", "or", "break", "continue", "pass", "def", "class", "async", "await", "return", "True", "False", "None", "import", "from", "as", "global", "nonlocal", "is", "lambda", "try", "except", "finally", "raise", "assert", "del", "with"]);
const STEP_LIMIT = 200000;
const CALL_DEPTH_LIMIT = 100;

class BreakSignal {}
class ContinueSignal {}
class ReturnSignal { constructor(value) { this.value = value; } }
class PyTuple extends Array {}
class PyDict { constructor() { this.map = new Map(); } }
class PyClass { constructor(name, base, attrs) { this.name = name; this.base = base; this.attrs = attrs; } }
class PyInstance { constructor(cls) { this.cls = cls; this.attrs = new Map(); } }
class SuperProxy { constructor(cls, self) { this.cls = cls; this.self = self; } }
class RaiseSignal { constructor(instance, line) { this.instance = instance; this.line = line; } }
const typedError = (type, line, message) => Object.assign(Error(line + "행: " + message), { pyType: type });
const fatalError = message => Object.assign(Error(message), { fatal: true });

const tuple = items => PyTuple.from(items);

function unescapeString(raw) {
  return raw.replace(/\\(.)/g, (_, ch) => ({ n: "\n", t: "\t", "\\": "\\", "'": "'", '"': '"' })[ch] ?? "\\" + ch);
}

function tokenize(source) {
  const tokens = [];
  const lines = source.replace(/\t/g, "    ").split(/\r?\n/);
  const indents = [0];
  let depth = 0;
  const open = [];
  const CLOSE = { "(": ")", "[": "]", "{": "}" };
  const push = (type, value, line) => tokens.push({ type, value, line });
  const endStatement = line => {
    const last = tokens[tokens.length - 1];
    if (last && last.type !== "NEWLINE" && last.type !== "INDENT" && last.type !== "DEDENT") push("NEWLINE", null, line);
  };
  for (let n = 0; n < lines.length; n++) {
    const text = lines[n];
    const line = n + 1;
    let i = 0;
    if (depth === 0) {
      let col = 0;
      while (text[col] === " ") col++;
      const rest = text.slice(col);
      if (!rest || rest[0] === "#") continue;
      if (col > indents[indents.length - 1]) { indents.push(col); push("INDENT", null, line); }
      while (col < indents[indents.length - 1]) { indents.pop(); push("DEDENT", null, line); }
      if (col !== indents[indents.length - 1]) throw Error(line + "행: 들여쓰기 칸 수가 위쪽 코드와 맞지 않아요.");
      i = col;
    }
    while (i < text.length) {
      const ch = text[i];
      const rest = text.slice(i);
      if (ch === " ") { i++; continue; }
      if (ch === "#") break;
      const num = rest.match(/^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/);
      if (num) { push("NUM", Number(num[0]), line); i += num[0].length; continue; }
      const str = rest.match(/^([fFrR]{0,2})("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/);
      if (str) {
        const raw = str[2].slice(1, -1);
        push(/f/i.test(str[1]) ? "FSTR" : "STR", /r/i.test(str[1]) ? raw : unescapeString(raw), line);
        i += str[0].length;
        continue;
      }
      if (ch === '"' || ch === "'") throw Error(line + "행: 따옴표로 시작한 문자열이 닫히지 않았어요.");
      const name = rest.match(/^[A-Za-z_가-힣][\w가-힣]*/);
      if (name) { push(KEYWORDS.has(name[0]) ? "KW" : "NAME", name[0], line); i += name[0].length; continue; }
      const op = rest.match(/^(?:\*\*=|\/\/=|\*\*|\/\/|==|!=|<=|>=|\+=|-=|\*=|\/=|%=|->|[-+*\/%<>=()[\]{},:.;])/);
      if (!op) throw Error(line + "행: 알 수 없는 문자 '" + ch + "'가 있어요.");
      if (op[0] === ";" && depth === 0) { endStatement(line); i++; continue; }
      if ("([{".includes(op[0])) { open.push({ ch: op[0], line }); depth = open.length; }
      if (")]}".includes(op[0])) {
        const top = open.pop();
        if (!top) throw Error(line + "행: 여는 괄호 없이 닫는 괄호 '" + op[0] + "'가 나왔어요.");
        if (CLOSE[top.ch] !== op[0]) throw Error(line + "행: " + top.line + "행에서 연 '" + top.ch + "'를 '" + op[0] + "'로 닫았어요. '" + CLOSE[top.ch] + "'로 닫아 주세요.");
        depth = open.length;
      }
      push("OP", op[0], line);
      i += op[0].length;
    }
    if (depth === 0) endStatement(line);
  }
  if (open.length) {
    const top = open[open.length - 1];
    throw Error(top.line + "행: '" + top.ch + "' 괄호가 닫히지 않았어요. 짝이 되는 '" + CLOSE[top.ch] + "'를 붙여 주세요.");
  }
  const lastLine = lines.length;
  endStatement(lastLine);
  while (indents.length > 1) { indents.pop(); push("DEDENT", null, lastLine); }
  push("EOF", null, lastLine);
  return tokens;
}

function parseProgram(source) {
  const tokens = tokenize(source);
  let pos = 0;
  const peek = () => tokens[pos];
  const is = (type, value) => tokens[pos].type === type && (value === undefined || tokens[pos].value === value);
  const isOp = value => is("OP", value);
  const isKw = value => is("KW", value);
  const take = () => tokens[pos++];
  const fail = (message, token = tokens[pos]) => { throw Error(token.line + "행: " + message); };
  const expectOp = value => (isOp(value) ? take() : fail("'" + value + "'가 필요해요."));
  const endOfLine = () => is("NEWLINE") || is("EOF");

  function nameTargets(what) {
    const targets = [];
    const paren = isOp("(") ? take() : null;
    for (;;) {
      const target = take();
      if (target.type !== "NAME") fail(what + " 다음에는 변수 이름이 필요해요.", target);
      targets.push(target.value);
      if (!isOp(",")) break;
      take();
    }
    if (paren) expectOp(")");
    return targets;
  }

  function block() {
    if (!is("NEWLINE")) return simpleStatements();
    take();
    if (!is("INDENT")) fail("':' 다음 줄은 들여써야 해요.");
    take();
    const body = [];
    while (!is("DEDENT") && !is("EOF")) body.push(...statement());
    if (is("DEDENT")) take();
    return body;
  }

  function statement() {
    const token = peek();
    if (token.type === "INDENT") fail("필요 없는 들여쓰기가 있어요.");
    if (token.type === "KW") {
      if (token.value === "if") return [ifStatement()];
      if (token.value === "elif" || token.value === "else") fail("'" + token.value + "' 앞에 짝이 되는 if가 없어요.");
      if (token.value === "while") {
        take();
        const test = expression();
        expectOp(":");
        return [{ type: "While", test, body: block(), line: token.line }];
      }
      if (token.value === "for") {
        take();
        const targets = nameTargets("for");
        if (!isKw("in")) fail("for 문에는 'in'이 필요해요.");
        take();
        const iter = expression();
        expectOp(":");
        return [{ type: "For", targets, iter, body: block(), line: token.line }];
      }
      if (token.value === "class") return [classDef()];
      if (token.value === "try") return [tryStatement()];
      if (token.value === "with") fail("with 문은 지원하지 않아요.");
      if (token.value === "async") {
        take();
        if (!isKw("def")) fail("async 다음에는 def가 필요해요.");
      }
      if (isKw("def")) return [functionDef()];
    }
    return simpleStatements();
  }

  function ifStatement() {
    const token = take();
    const test = expression();
    expectOp(":");
    const body = block();
    let orelse = [];
    if (isKw("elif")) orelse = [ifStatement()];
    else if (isKw("else")) { take(); expectOp(":"); orelse = block(); }
    return { type: "If", test, body, orelse, line: token.line };
  }

  function tryStatement() {
    const token = take();
    expectOp(":");
    const body = block();
    const handlers = [];
    while (isKw("except")) {
      const at = take();
      let kind = null;
      let name = null;
      if (!isOp(":")) {
        kind = expression();
        if (isKw("as")) {
          take();
          const alias = take();
          if (alias.type !== "NAME") fail("as 다음에는 변수 이름이 필요해요.", alias);
          name = alias.value;
        }
      }
      expectOp(":");
      handlers.push({ kind, name, body: block(), line: at.line });
    }
    let orelse = [];
    let final = [];
    if (isKw("else")) {
      if (!handlers.length) fail("except 없이 else를 쓸 수 없어요.");
      take(); expectOp(":"); orelse = block();
    }
    if (isKw("finally")) { take(); expectOp(":"); final = block(); }
    if (!handlers.length && !final.length) fail("try 다음에는 except나 finally가 필요해요.", token);
    return { type: "Try", body, handlers, orelse, final, line: token.line };
  }

  function classDef() {
    const token = take();
    const name = take();
    if (name.type !== "NAME") fail("class 다음에는 클래스 이름이 필요해요.", name);
    let base = null;
    if (isOp("(")) {
      take();
      if (!isOp(")")) base = expression();
      if (isOp(",")) fail("부모 클래스는 하나만 쓸 수 있어요.");
      expectOp(")");
    }
    expectOp(":");
    return { type: "Class", name: name.value, base, body: block(), line: token.line };
  }

  function functionDef() {
    const token = take();
    const name = take();
    if (name.type !== "NAME") fail("def 다음에는 함수 이름이 필요해요.", name);
    expectOp("(");
    const params = parseParams(")");
    take();
    if (isOp("->")) { take(); expression(); }
    expectOp(":");
    return { type: "Def", name: name.value, params, body: block(), line: token.line };
  }

  function parseParams(closer) {
    const params = [];
    while (!isOp(closer)) {
      let kind = "plain";
      if (isOp("**")) { take(); kind = "dstar"; }
      else if (isOp("*")) {
        take();
        kind = "star";
        if (isOp(",")) { take(); continue; }
      }
      const param = take();
      if (param.type !== "NAME") fail("매개변수 이름이 필요해요.", param);
      if (closer === ")" && isOp(":")) { take(); expression(); }
      let fallback = null;
      if (kind === "plain" && isOp("=")) { take(); fallback = expression(); }
      params.push({ name: param.value, fallback, kind });
      if (!isOp(closer)) expectOp(",");
    }
    return params;
  }

  function simpleStatements() {
    const node = simpleStatement();
    if (is("NEWLINE")) take();
    else if (!is("EOF") && !is("DEDENT")) fail("한 줄에는 문장 하나만 쓸 수 있어요.");
    return [node];
  }

  function simpleStatement() {
    const token = peek();
    if (token.type === "KW") {
      if (token.value === "pass") { take(); return { type: "Pass", line: token.line }; }
      if (token.value === "break") { take(); return { type: "Break", line: token.line }; }
      if (token.value === "continue") { take(); return { type: "Continue", line: token.line }; }
      if (token.value === "return") { take(); return { type: "Return", value: endOfLine() ? null : exprList(), line: token.line }; }
      if (token.value === "global" || token.value === "nonlocal") {
        take();
        const names = [];
        for (;;) {
          const name = take();
          if (name.type !== "NAME") fail(token.value + " 다음에는 변수 이름이 필요해요.", name);
          names.push(name.value);
          if (!isOp(",")) break;
          take();
        }
        return { type: "Global", names, line: token.line };
      }
      if (token.value === "raise") {
        take();
        return { type: "Raise", value: endOfLine() ? null : expression(), line: token.line };
      }
      if (token.value === "assert") {
        take();
        const test = expression();
        let message = null;
        if (isOp(",")) { take(); message = expression(); }
        return { type: "Assert", test, message, line: token.line };
      }
      if (token.value === "del") {
        take();
        const targets = [];
        for (;;) {
          const target = expression();
          if (!["Name", "Index", "Attr"].includes(target.type)) fail("del 다음에는 변수, 리스트·딕셔너리 칸, 속성이 필요해요.");
          targets.push(target);
          if (!isOp(",")) break;
          take();
        }
        return { type: "Del", targets, line: token.line };
      }
      if (token.value === "import" || token.value === "from") {
        while (!endOfLine()) take();
        return { type: "Pass", line: token.line };
      }
    }
    const target = exprList();
    if (isOp(":") && target.type === "Name") { take(); expression(); if (!isOp("=")) return { type: "Pass", line: token.line }; }
    if (isOp("=")) {
      const targets = [target];
      let value;
      for (;;) {
        take();
        value = exprList();
        if (!isOp("=")) break;
        targets.push(value);
      }
      targets.forEach(assertTarget);
      return { type: "Assign", targets, value, line: token.line };
    }
    if (is("OP") && ["+=", "-=", "*=", "/=", "//=", "%=", "**="].includes(peek().value)) {
      const op = take().value.slice(0, -1);
      if (!["Name", "Index", "Attr"].includes(target.type)) fail("'" + op + "=' 왼쪽에는 변수 하나만 쓸 수 있어요.");
      return { type: "AugAssign", target, op, value: expression(), line: token.line };
    }
    return { type: "Expr", expr: target, line: token.line };
  }

  function assertTarget(node) {
    if (node.type === "Tuple" || node.type === "List") { node.items.forEach(assertTarget); return; }
    if (node.type === "Slice") fail("슬라이스 자리에는 값을 넣을 수 없어요.");
    if (!["Name", "Index", "Attr"].includes(node.type)) fail("값을 넣을 수 있는 자리는 변수, 리스트·딕셔너리 칸, 속성뿐이에요.");
  }

  function exprList() {
    const first = expression();
    if (!isOp(",")) return first;
    const items = [first];
    while (isOp(",")) {
      take();
      if (endOfLine() || isOp("=") || isOp(")")) break;
      items.push(expression());
    }
    return { type: "Tuple", items };
  }

  function expression() {
    if (isKw("lambda")) {
      const token = take();
      const params = parseParams(":");
      take();
      return { type: "Lambda", params, body: expression(), line: token.line };
    }
    const value = orExpr();
    if (isKw("if")) {
      take();
      const test = orExpr();
      if (!isKw("else")) fail("조건 표현식에는 else가 필요해요.");
      take();
      return { type: "Ternary", test, body: value, orelse: expression() };
    }
    return value;
  }
  function orExpr() {
    let left = andExpr();
    while (isKw("or")) { take(); left = { type: "Or", left, right: andExpr() }; }
    return left;
  }
  function andExpr() {
    let left = notExpr();
    while (isKw("and")) { take(); left = { type: "And", left, right: notExpr() }; }
    return left;
  }
  function notExpr() {
    if (isKw("not")) { take(); return { type: "Not", operand: notExpr() }; }
    return comparison();
  }
  function comparison() {
    const first = arith();
    const ops = [];
    const rights = [];
    for (;;) {
      const token = peek();
      let op = null;
      if (token.type === "OP" && ["<", ">", "==", "!=", "<=", ">="].includes(token.value)) { take(); op = token.value; }
      else if (isKw("in")) { take(); op = "in"; }
      else if (isKw("not") && tokens[pos + 1].type === "KW" && tokens[pos + 1].value === "in") { take(); take(); op = "not in"; }
      else if (isKw("is")) { take(); op = "is"; if (isKw("not")) { take(); op = "is not"; } }
      if (!op) break;
      ops.push(op);
      rights.push(arith());
    }
    return ops.length ? { type: "Compare", first, ops, rights, line: tokens[pos - 1].line } : first;
  }
  function arith() {
    let left = term();
    while (isOp("+") || isOp("-")) { const op = take(); left = { type: "Bin", op: op.value, left, right: term(), line: op.line }; }
    return left;
  }
  function term() {
    let left = factor();
    while (isOp("*") || isOp("/") || isOp("//") || isOp("%")) { const op = take(); left = { type: "Bin", op: op.value, left, right: factor(), line: op.line }; }
    return left;
  }
  function factor() {
    if (isOp("-") || isOp("+")) { const op = take(); return { type: "Unary", op: op.value, operand: factor(), line: op.line }; }
    return power();
  }
  function power() {
    const base = awaitExpr();
    if (isOp("**")) { const op = take(); return { type: "Bin", op: "**", left: base, right: factor(), line: op.line }; }
    return base;
  }
  function awaitExpr() {
    if (isKw("await")) take();
    return primary();
  }
  function primary() {
    let node = atom();
    for (;;) {
      if (isOp("(")) {
        const open = take();
        const args = [];
        const kwargs = {};
        while (!isOp(")")) {
          if (is("NAME") && tokens[pos + 1].type === "OP" && tokens[pos + 1].value === "=") {
            const key = take().value;
            take();
            kwargs[key] = expression();
          } else if (isOp("**")) { take(); args.push({ type: "DStar", value: expression() }); }
          else if (isOp("*")) { take(); args.push({ type: "Star", value: expression() }); }
          else {
            const arg = expression();
            args.push(isKw("for") ? { type: "ListComp", element: arg, clauses: compClauses() } : arg);
          }
          if (!isOp(")")) expectOp(",");
        }
        take();
        node = { type: "Call", func: node, args, kwargs, line: open.line };
      } else if (isOp("[")) {
        const open = take();
        let lower = null;
        let upper = null;
        let step = null;
        let slice = false;
        if (!isOp(":")) lower = exprList();
        if (isOp(":")) {
          slice = true;
          take();
          if (!isOp("]") && !isOp(":")) upper = expression();
          if (isOp(":")) { take(); if (!isOp("]")) step = expression(); }
        }
        expectOp("]");
        node = slice
          ? { type: "Slice", target: node, lower, upper, step, line: open.line }
          : { type: "Index", target: node, index: lower, line: open.line };
      } else if (isOp(".")) {
        const dot = take();
        const name = take();
        if (name.type !== "NAME") fail("'.' 다음에는 이름이 필요해요.", name);
        node = { type: "Attr", target: node, name: name.value, line: dot.line };
      } else return node;
    }
  }
  function compClauses() {
    const clauses = [];
    while (isKw("for")) {
      take();
      const targets = nameTargets("for");
      if (!isKw("in")) fail("for에는 'in'이 필요해요.");
      take();
      const iter = orExpr();
      const conditions = [];
      while (isKw("if")) { take(); conditions.push(orExpr()); }
      clauses.push({ targets, iter, conditions });
    }
    return clauses;
  }

  function atom() {
    const token = take();
    if (token.type === "NUM") return { type: "Const", value: token.value };
    if (token.type === "STR" || token.type === "FSTR") {
      const parts = [];
      let current = token;
      for (;;) {
        parts.push(current.type === "FSTR" ? fstring(current) : { type: "Const", value: current.value });
        if (!(is("STR") || is("FSTR"))) break;
        current = take();
      }
      return parts.length === 1 ? parts[0] : { type: "Concat", parts };
    }
    if (token.type === "KW" && token.value === "True") return { type: "Const", value: true };
    if (token.type === "KW" && token.value === "False") return { type: "Const", value: false };
    if (token.type === "KW" && token.value === "None") return { type: "Const", value: null };
    if (token.type === "NAME") return { type: "Name", name: token.value, line: token.line };
    if (token.type === "OP" && token.value === "(") {
      if (isOp(")")) { take(); return { type: "Tuple", items: [] }; }
      const inner = expression();
      if (isKw("for")) { const comp = { type: "ListComp", element: inner, clauses: compClauses() }; expectOp(")"); return comp; }
      if (isOp(",")) {
        const items = [inner];
        while (isOp(",")) { take(); if (isOp(")")) break; items.push(expression()); }
        expectOp(")");
        return { type: "Tuple", items };
      }
      expectOp(")");
      return inner;
    }
    if (token.type === "OP" && token.value === "[") {
      const items = [];
      while (!isOp("]")) {
        items.push(expression());
        if (items.length === 1 && isKw("for")) { const comp = { type: "ListComp", element: items[0], clauses: compClauses() }; expectOp("]"); return comp; }
        if (!isOp("]")) expectOp(",");
      }
      take();
      return { type: "List", items };
    }
    if (token.type === "OP" && token.value === "{") {
      const keys = [];
      const values = [];
      while (!isOp("}")) {
        keys.push(expression());
        if (!isOp(":")) fail("딕셔너리는 {키: 값} 형태로 써 주세요. 집합(set)은 지원하지 않아요.");
        take();
        values.push(expression());
        if (keys.length === 1 && isKw("for")) {
          const comp = { type: "DictComp", key: keys[0], value: values[0], clauses: compClauses(), line: token.line };
          expectOp("}");
          return comp;
        }
        if (!isOp("}")) expectOp(",");
      }
      take();
      return { type: "Dict", keys, values, line: token.line };
    }
    if (token.type === "NEWLINE" || token.type === "EOF") fail("문장이 중간에 끝났어요.", token);
    fail("'" + (token.value ?? token.type) + "' 자리에 값이 필요해요.", token);
  }
  function fstring(token) {
    const parts = [];
    const text = token.value;
    let buffer = "";
    for (let i = 0; i < text.length; i++) {
      if (text[i] === "{" && text[i + 1] === "{") { buffer += "{"; i++; continue; }
      if (text[i] === "}" && text[i + 1] === "}") { buffer += "}"; i++; continue; }
      if (text[i] !== "{") { buffer += text[i]; continue; }
      const close = text.indexOf("}", i);
      if (close < 0) fail("f-문자열의 '{'가 닫히지 않았어요.", token);
      let inner = text.slice(i + 1, close);
      let spec = "";
      const colon = inner.lastIndexOf(":");
      if (colon > 0 && /^[\d.]*[fd]?$/.test(inner.slice(colon + 1))) { spec = inner.slice(colon + 1); inner = inner.slice(0, colon); }
      if (buffer) { parts.push({ type: "Const", value: buffer }); buffer = ""; }
      let sub;
      try { sub = parseExpressionSource(inner); }
      catch (error) { fail("f-문자열 안의 식을 확인해 주세요.", token); }
      parts.push({ type: "Format", expr: sub, spec, line: token.line });
      i = close;
    }
    if (buffer) parts.push({ type: "Const", value: buffer });
    return parts.length === 1 ? parts[0] : { type: "Concat", parts };
  }

  const body = [];
  while (!is("EOF")) {
    if (is("NEWLINE")) { take(); continue; }
    body.push(...statement());
  }
  return body;
}

function parseExpressionSource(source) {
  const program = parseProgram(source);
  if (program.length !== 1 || program[0].type !== "Expr") throw Error("식이 올바르지 않아요.");
  return program[0].expr;
}

function formatValue(value, nested) {
  if (value === null || value === undefined) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  if (typeof value === "number") {
    if (value === Infinity) return "inf";
    if (value === -Infinity) return "-inf";
    return Number.isInteger(value) ? String(value) : String(Math.round(value * 1e6) / 1e6);
  }
  if (typeof value === "string") return nested ? "'" + value + "'" : value;
  if (value instanceof PyTuple) return "(" + value.map(item => formatValue(item, true)).join(", ") + (value.length === 1 ? ",)" : ")");
  if (Array.isArray(value)) return "[" + value.map(item => formatValue(item, true)).join(", ") + "]";
  if (value instanceof PyDict) return "{" + Array.from(value.map.values(), ([key, item]) => formatValue(key, true) + ": " + formatValue(item, true)).join(", ") + "}";
  if (value instanceof PyClass) return "<class '" + value.name + "'>";
  if (value instanceof PyInstance) {
    const args = value.attrs.get("args");
    if (args instanceof PyTuple) return args.length === 0 ? "" : args.length === 1 ? formatValue(args[0]) : formatValue(args);
    return "<" + value.cls.name + " 객체>";
  }
  if (typeof value === "function" || (value && value.def)) return "<function>";
  return "<object>";
}

// The candidate closest to a misspelled name (at most 2 edits, or a clear prefix), or "".
function closestName(name, candidates) {
  const distance = (a, b) => {
    const row = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      let prev = row[0];
      row[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const keep = row[j];
        row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = keep;
      }
    }
    return row[b.length];
  };
  let best = "", bestScore = Infinity;
  for (const candidate of candidates) {
    if (candidate.startsWith("_")) continue;
    const score = distance(name.toLowerCase(), candidate.toLowerCase());
    if (score < bestScore) { best = candidate; bestScore = score; }
  }
  return name.length >= 3 && bestScore <= Math.min(2, Math.floor(name.length / 2)) ? best : "";
}

function truthy(value) {
  if (Array.isArray(value)) return value.length > 0;
  if (value instanceof PyDict) return value.map.size > 0;
  return Boolean(value);
}

function sameValue(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, i) => sameValue(item, b[i]));
  if (a instanceof PyDict && b instanceof PyDict) {
    if (a.map.size !== b.map.size) return false;
    for (const [key, [, value]] of a.map) if (!b.map.has(key) || !sameValue(value, b.map.get(key)[1])) return false;
    return true;
  }
  return a === b;
}

function isPlainObject(value) {
  if (!value || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto !== null && Object.getPrototypeOf(proto) === null;
}

async function runProgram(source, robot, language, lab) {
  const ros = language === "ros2";
  const armLab = lab === "arm";
  const lineLab = lab === "line";
  const mazeLab = lab === "maze";
  const drawLab = lab === "draw";
  const program = parseProgram(source);
  if (!program.length) throw Error("실행할 코드가 없어요.");
  let steps = 0;
  let callDepth = 0;
  let loudScan = false;

  const tick = line => {
    if (!active) throw fatalError("Execution stopped");
    if (++steps > STEP_LIMIT) throw fatalError(line + "행: 실행 단계가 너무 많아 멈췄어요. 끝나지 않는 반복이 있는지 확인해 주세요.");
  };
  const say = (args, sep = " ") => postMessage({ type: "log", message: args.map(value => formatValue(value)).join(sep) });
  const number = (value, line, what) => {
    if (typeof value === "boolean") return Number(value);
    if (typeof value !== "number" || Number.isNaN(value)) throw typedError("TypeError", line, what + "에는 숫자가 필요해요.");
    return value;
  };
  const nums = (args, line, name) => args.map(value => number(value, line, name + "()"));
  const items = (value, line) => {
    if (Array.isArray(value)) return Array.from(value);
    if (typeof value === "string") return [...value];
    if (value instanceof PyDict) return Array.from(value.map.values(), ([key]) => key);
    throw typedError("TypeError", line, formatValue(value, true) + "은(는) 하나씩 꺼낼 수 없는 값이에요.");
  };
  const dictKey = (key, line) => {
    if (Array.isArray(key) && !(key instanceof PyTuple)) throw typedError("TypeError", line, "리스트는 딕셔너리 키로 쓸 수 없어요. 튜플을 써 주세요.");
    if (key instanceof PyDict || key instanceof PyInstance) throw typedError("TypeError", line, "이 값은 딕셔너리 키로 쓸 수 없어요.");
    if (typeof key === "boolean") return "n:" + Number(key);
    if (typeof key === "number") return "n:" + key;
    if (typeof key === "string") return "s:" + key;
    if (key === null) return "None";
    return "t:" + key.map(item => dictKey(item, line)).join("\u0001");
  };
  const dictGet = (dict, key, line) => {
    const entry = dict.map.get(dictKey(key, line));
    if (!entry) throw typedError("KeyError", line, "딕셔너리에 " + formatValue(key, true) + " 키가 없어요.");
    return entry[1];
  };
  const dictSet = (dict, key, value, line) => dict.map.set(dictKey(key, line), [key, value]);
  const kwFlag = (kwargs, name) => Boolean(kwargs && kwargs[name]);

  const robotApi = {
    forward: async (args, line) => { await robot.forward(number(args[0], line, "forward()")); return null; },
    turn: async (args, line) => { await robot.turn(number(args[0], line, "turn()")); return null; },
    scan: async () => (loudScan ? await robot.scan() : await robot.sense()).slice(),
    wait: async (args, line) => { await robot.wait(number(args[0], line, "wait()")); return null; },
    setSpeed: async (args, line) => { await robot.setSpeed(number(args[0], line, "setSpeed()")); return null; },
    log: async args => { say(args); return null; },
    atGoal: async () => Boolean(await robot.atGoal())
  };
  robotApi.set_speed = robotApi.setSpeed;
  robotApi.at_goal = robotApi.atGoal;
  // Robot arm lab: thin wrappers; kinematics and collisions run on the page.
  const armCall = async (name, args, line) => {
    try { return await robot.command(name, args); }
    catch (error) {
      const message = error && error.message || String(error);
      if (message === "Execution stopped") throw fatalError(message);
      throw typedError(/충돌/.test(message) ? "RuntimeError" : "ValueError", line, message);
    }
  };
  const armState = () => robot.command("arm_state", []);
  const armApi = {
    move_joints: async (args, line) => { await armCall("arm_move", nums(args.slice(0, 3), line, "move_joints"), line); return null; },
    rotate: async (args, line) => { await armCall("arm_rotate", nums(args.slice(0, 2), line, "rotate"), line); return null; },
    move_to: async (args, line, kwargs) => {
      const pick = (i, key) => (args.length > i ? args[i] : kwargs[key]);
      if ([pick(0, "x"), pick(1, "y"), pick(2, "z")].some(value => value === undefined)) throw typedError("TypeError", line, "move_to()에는 x, y, z 세 좌표가 필요해요. (z는 높이)");
      await armCall("arm_move_to", nums([pick(0, "x"), pick(1, "y"), pick(2, "z")], line, "move_to"), line);
      return null;
    },
    grab: async () => Boolean(await robot.command("arm_grab", [])),
    release: async () => Boolean(await robot.command("arm_release", [])),
    angles: async () => tuple((await armState()).angles),
    position: async () => tuple((await armState()).tip),
    box_position: async () => tuple((await armState()).box),
    target_position: async () => tuple((await armState()).target),
    holding: async () => Boolean((await armState()).holding),
    done: async () => Boolean((await armState()).done),
    set_speed: async (args, line) => { await armCall("arm_speed", [number(args[0], line, "set_speed()")], line); return null; },
    wait: async (args, line) => { await robot.wait(number(args[0], line, "wait()")); return null; },
    log: async args => { say(args); return null; }
  };
  // Line tracer lab: wheel speeds keep running between calls, like real motors.
  const lineState = () => robot.command("line_state", []);
  const lineDrive = async (left, right, seconds, line) => {
    try { return await robot.command("line_drive", [left, right, seconds]); }
    catch (error) {
      const message = error && error.message || String(error);
      if (message === "Execution stopped") throw fatalError(message);
      throw typedError("ValueError", line, message);
    }
  };
  const lineApi = {
    drive: async (args, line, kwargs) => {
      const left = args.length > 0 ? args[0] : kwargs.left, right = args.length > 1 ? args[1] : kwargs.right;
      if (left === undefined || right === undefined) throw typedError("TypeError", line, "drive()에는 왼쪽, 오른쪽 바퀴 속도 두 개가 필요해요. 예: line.drive(120, 120)");
      const seconds = args.length > 2 ? args[2] : kwargs.seconds !== undefined ? kwargs.seconds : 0.05;
      await lineDrive(number(left, line, "drive() 왼쪽 속도"), number(right, line, "drive() 오른쪽 속도"), number(seconds, line, "drive() 시간"), line);
      return null;
    },
    stop: async () => { await robot.command("line_stop", []); return null; },
    sensors: async () => (await lineState()).sensors.slice(),
    position: async () => tuple((await lineState()).pose),
    progress: async () => (await lineState()).progress,
    finished: async () => Boolean((await lineState()).done),
    wait: async (args, line) => { await robot.wait(number(args[0], line, "wait()")); return null; },
    log: async args => { say(args); return null; }
  };
  // Maze lab: the robot moves one cell at a time and turns 90 degrees; three distance sensors (left, front, right).
  const mazeState = () => robot.command("maze_state", []);
  const mazeCall = async (name, args, line) => {
    try { return await robot.command(name, args); }
    catch (error) {
      const message = error && error.message || String(error);
      if (message === "Execution stopped") throw fatalError(message);
      throw typedError("ValueError", line, message);
    }
  };
  const mazeApi = {
    forward: async (args, line, kwargs) => {
      const cells = number(args.length > 0 ? args[0] : kwargs.cells !== undefined ? kwargs.cells : 1, line, "forward() 칸 수");
      if (!Number.isInteger(cells) || cells < 1 || cells > 20) throw typedError("ValueError", line, "forward()에는 1~20 사이 정수 칸 수를 넣어 주세요. 예: maze.forward(2)");
      return Boolean((await mazeCall("maze_forward", [cells], line)).ok);
    },
    turn_left: async (args, line) => { await mazeCall("maze_turn", ["left"], line); return null; },
    turn_right: async (args, line) => { await mazeCall("maze_turn", ["right"], line); return null; },
    distances: async () => (await mazeState()).distances.slice(),
    wall_left: async () => Boolean((await mazeState()).walls[0]),
    wall_front: async () => Boolean((await mazeState()).walls[1]),
    wall_right: async () => Boolean((await mazeState()).walls[2]),
    position: async () => { const st = await mazeState(); return tuple([st.cell[0], st.cell[1], st.heading]); },
    goal: async () => tuple((await mazeState()).goal),
    at_goal: async () => Boolean((await mazeState()).done),
    wait: async (args, line) => { await robot.wait(number(args[0], line, "wait()")); return null; },
    log: async args => { say(args); return null; }
  };
  // Drawing lab: a turtle-style pen robot. Headings are degrees clockwise on screen (0 = right).
  const drawState = () => robot.command("draw_state", []);
  const drawCall = async (name, args, line) => {
    try { return await robot.command(name, args); }
    catch (error) {
      const message = error && error.message || String(error);
      if (message === "Execution stopped") throw fatalError(message);
      throw typedError("ValueError", line, message);
    }
  };
  const rgbText = (values, line) => {
    const rgb = values.map(value => number(value, line, "색 값"));
    if (!rgb.every(value => value >= 0 && value <= 255)) throw typedError("ValueError", line, "r, g, b는 0~255 사이 숫자여야 해요.");
    return "rgb(" + rgb.map(Math.round).join(", ") + ")";
  };
  const xyArgs = (args, kwargs, line, what) => {
    const pair = args.length === 1 && Array.isArray(args[0]) ? args[0] : [args.length > 0 ? args[0] : kwargs.x, args.length > 1 ? args[1] : kwargs.y];
    if (pair.length !== 2 || pair.some(value => value === undefined)) throw typedError("TypeError", line, what + "에는 x, y 두 좌표가 필요해요. 예: pen.goto(450, 270)");
    return pair.map(value => number(value, line, what + " 좌표"));
  };
  const drawApi = {
    forward: async (args, line) => { await drawCall("draw_move", [number(args[0], line, "forward() 거리")], line); return null; },
    backward: async (args, line) => { await drawCall("draw_move", [-number(args[0], line, "backward() 거리")], line); return null; },
    left: async (args, line) => { await drawCall("draw_turn", [-number(args[0], line, "left() 각도")], line); return null; },
    right: async (args, line) => { await drawCall("draw_turn", [number(args[0], line, "right() 각도")], line); return null; },
    goto: async (args, line, kwargs) => { await drawCall("draw_goto", xyArgs(args, kwargs, line, "goto()"), line); return null; },
    circle: async (args, line, kwargs) => {
      const radius = args.length > 0 ? args[0] : kwargs.radius;
      if (radius === undefined) throw typedError("TypeError", line, "circle()에는 반지름이 필요해요. 예: pen.circle(50)");
      const extent = args.length > 1 ? args[1] : kwargs.extent !== undefined ? kwargs.extent : 360;
      await drawCall("draw_circle", [number(radius, line, "circle() 반지름"), number(extent, line, "circle() 각도")], line);
      return null;
    },
    up: async (args, line) => { await drawCall("draw_pen", [false], line); return null; },
    down: async (args, line) => { await drawCall("draw_pen", [true], line); return null; },
    color: async (args, line) => {
      let color;
      if (args.length >= 3) color = rgbText(args.slice(0, 3), line);
      else if (args.length === 1 && Array.isArray(args[0]) && args[0].length === 3) color = rgbText(args[0], line);
      else if (args.length === 1 && typeof args[0] === "string") color = args[0];
      else throw typedError("TypeError", line, "color()에는 \"red\"나 \"#ff8800\" 같은 문자열, 또는 r, g, b 세 숫자를 넣어 주세요.");
      await drawCall("draw_pen", [null, color], line);
      return null;
    },
    width: async (args, line) => { await drawCall("draw_pen", [null, null, number(args[0], line, "width() 굵기")], line); return null; },
    speed: async (args, line) => { await drawCall("draw_speed", [number(args[0], line, "speed() 값")], line); return null; },
    position: async () => tuple((await drawState()).pose),
    heading: async () => (await drawState()).pose[2],
    is_down: async () => Boolean((await drawState()).pen.down),
    clear: async (args, line) => { await drawCall("draw_clear", [], line); return null; },
    wait: async (args, line) => { await robot.wait(number(args[0], line, "wait()")); return null; },
    log: async args => { say(args); return null; }
  };
  const sleep = async (args, line) => { await robot.wait(number(args[0], line, "sleep()") * 1000); return null; };
  const logOut = async args => { say(args); return null; };
  const logger = { info: logOut, warn: logOut, warning: logOut, error: logOut, debug: logOut };

  // ---- ROS 2 mode: topics, timers and rclpy.spin on top of the simulator ----
  // /cmd_vel takes Twist (linear.x px/s, angular.z rad/s, positive = turn left as in ROS),
  // /scan publishes LaserScan (ranges from right to left), /odom publishes Odometry (y axis up).
  const SPIN_DT = 0.05;
  const SCAN_ANGLES = [-72, -36, 0, 36, 72].map(deg => deg * Math.PI / 180);
  const rosState = { time: 0, cmd: { v: 0, w: 0 }, published: false, shutdown: false, subs: [], timers: [] };
  const msgClasses = new Map();
  const msgClass = name => {
    if (!msgClasses.has(name)) msgClasses.set(name, new PyClass(name, null, new Map()));
    return msgClasses.get(name);
  };
  const makeMsg = (name, fields) => {
    const instance = new PyInstance(msgClass(name));
    for (const [key, value] of Object.entries(fields)) instance.attrs.set(key, value);
    return instance;
  };
  const vector3 = (x = 0, y = 0, z = 0) => makeMsg("Vector3", { x, y, z });
  const Vector3 = msgClass("Vector3");
  Vector3.attrs.set("__init__", async (args, line, kwargs) => {
    ["x", "y", "z"].forEach((key, i) => args[0].attrs.set(key, number(args[i + 1] ?? kwargs[key] ?? 0, line, "Vector3." + key)));
    return null;
  });
  const Twist = msgClass("Twist");
  Twist.attrs.set("__init__", async (args, line, kwargs) => {
    args[0].attrs.set("linear", kwargs.linear || vector3());
    args[0].attrs.set("angular", kwargs.angular || vector3());
    return null;
  });
  const LaserScan = msgClass("LaserScan");
  const Odometry = msgClass("Odometry");
  const topicName = (topic, line) => {
    if (typeof topic !== "string" || !topic) throw typedError("TypeError", line, "토픽 이름은 '/cmd_vel'처럼 문자열이어야 해요.");
    return topic.startsWith("/") ? topic : "/" + topic;
  };
  const vectorPart = (msg, part, axis, line) => {
    const vector = msg.attrs.get(part);
    const value = vector instanceof PyInstance ? vector.attrs.get(axis) : undefined;
    return number(value ?? 0, line, "Twist." + part + "." + axis);
  };
  const publish = (topic, msg, line) => {
    if (topic !== (drawLab ? "/turtle1/cmd_vel" : "/cmd_vel")) return;
    if (!(msg instanceof PyInstance) || msg.cls !== Twist) throw typedError("TypeError", line, "/cmd_vel에는 Twist 메시지를 보내야 해요.");
    rosState.cmd = { v: vectorPart(msg, "linear", "x", line), w: vectorPart(msg, "angular", "z", line) };
    rosState.published = true;
    rosState.fresh = true;
  };
  const scanMsg = distances => {
    const ranges = distances.slice().reverse();
    return makeMsg("LaserScan", {
      ranges,
      angle_min: SCAN_ANGLES[0],
      angle_max: SCAN_ANGLES[SCAN_ANGLES.length - 1],
      angle_increment: SCAN_ANGLES[1] - SCAN_ANGLES[0],
      range_min: 0,
      range_max: 248
    });
  };
  const odomMsg = pose => {
    const yaw = Math.atan2(Math.sin(-pose.a * Math.PI / 180), Math.cos(-pose.a * Math.PI / 180));
    const position = makeMsg("Point", { x: pose.x, y: 540 - pose.y, z: 0 });
    const orientation = makeMsg("Quaternion", { x: 0, y: 0, z: Math.sin(yaw / 2), w: Math.cos(yaw / 2) });
    const poseMsg = makeMsg("Pose", { position, orientation });
    const twistMsg = makeMsg("Twist", { linear: vector3(rosState.cmd.v), angular: vector3(0, 0, rosState.cmd.w) });
    return makeMsg("Odometry", { pose: makeMsg("PoseWithCovariance", { pose: poseMsg }), twist: makeMsg("TwistWithCovariance", { twist: twistMsg }) });
  };
  // Arm lab messages (std_msgs / sensor_msgs / geometry_msgs and a MoveTo service)
  const Float64MultiArray = msgClass("Float64MultiArray");
  Float64MultiArray.attrs.set("__init__", async (args, line, kwargs) => { args[0].attrs.set("data", kwargs.data !== undefined ? kwargs.data : []); return null; });
  const BoolMsg = msgClass("Bool");
  BoolMsg.attrs.set("__init__", async (args, line, kwargs) => { args[0].attrs.set("data", kwargs.data !== undefined ? kwargs.data : false); return null; });
  const Point = msgClass("Point");
  Point.attrs.set("__init__", async (args, line, kwargs) => { ["x", "y", "z"].forEach(key => args[0].attrs.set(key, kwargs[key] ?? 0)); return null; });
  const JointState = msgClass("JointState");
  const Float32MultiArray = msgClass("Float32MultiArray");
  Float32MultiArray.attrs.set("__init__", async (args, line, kwargs) => { args[0].attrs.set("data", kwargs.data !== undefined ? kwargs.data : []); return null; });
  const MoveToRequest = new PyClass("Request", null, new Map(Object.entries({
    __init__: async (args, line, kwargs) => {
      args[0].attrs.set("x", kwargs.x ?? 0);
      args[0].attrs.set("y", kwargs.y ?? 0);
      args[0].attrs.set("z", kwargs.z ?? 0);
      return null;
    }
  })));
  const MoveTo = new PyClass("MoveTo", null, new Map([["Request", MoveToRequest]]));
  const armRosState = { target: null };
  const armPoint = values => makeMsg("Point", { x: values[0], y: values[1], z: values[2] || 0 });
  // Drawing lab: a turtlesim-like interface (/turtle1/cmd_vel, /turtle1/pose, set_pen, teleport_absolute)
  // in px with the y axis up, theta in radians counterclockwise.
  const TurtlePose = new PyClass("Pose", null, new Map());
  const serviceType = (name, fields) => new PyClass(name, null, new Map([["Request", new PyClass("Request", null, new Map([["__init__", async (args, line, kwargs) => {
    for (const [key, fallback] of Object.entries(fields)) args[0].attrs.set(key, kwargs[key] !== undefined ? kwargs[key] : fallback);
    return null;
  }]]))]]));
  const SetPen = serviceType("SetPen", { r: 29, g: 23, b: 36, width: 3, off: 0 });
  const TeleportAbsolute = serviceType("TeleportAbsolute", { x: 450, y: 270, theta: 0 });
  const drawRos = { idle: 0 };
  function drawClient(args, line) {
    const services = { "/turtle1/set_pen": SetPen, "/turtle1/teleport_absolute": TeleportAbsolute };
    const name = topicName(args[2], line);
    if (!services[name] || services[name] !== args[1]) throw typedError("ValueError", line, "쓸 수 있는 서비스는 create_client(SetPen, '/turtle1/set_pen')과 create_client(TeleportAbsolute, '/turtle1/teleport_absolute')예요.");
    const type = args[1];
    const Request = type.attrs.get("Request");
    const callService = async (request, at) => {
      if (!(request instanceof PyInstance) || request.cls !== Request) throw typedError("TypeError", at, type.name + ".Request()를 만들어서 넣어 주세요.");
      const field = key => request.attrs.get(key) ?? 0;
      if (type === SetPen) await drawCall("draw_pen", [!truthy(field("off")), rgbText(["r", "g", "b"].map(field), at), number(field("width"), at, "SetPen width") || 1], at);
      else await drawCall("draw_teleport", [number(field("x"), at, "x"), 540 - number(field("y"), at, "y"), -number(field("theta"), at, "theta") * 180 / Math.PI], at);
      return makeMsg("Response", {});
    };
    return makeMsg("Client", {
      wait_for_service: async () => true,
      service_is_ready: async () => true,
      call: async (callArgs, at) => callService(callArgs[0], at),
      call_async: async (callArgs, at) => {
        const response = await callService(callArgs[0], at);
        return makeMsg("Future", { result: async () => response, done: async () => true });
      }
    });
  }
  const KNOWN_SUBSCRIPTIONS = drawLab ? { "/turtle1/pose": TurtlePose } : armLab
    ? { "/joint_states": JointState, "/arm/box": Point, "/arm/target": Point, "/arm/tip": Point }
    : lineLab ? { "/line_sensors": Float32MultiArray, "/odom": Odometry }
    : { "/scan": LaserScan, "/odom": Odometry };
  const ARM_PUBLISHERS = { "/arm/joint_commands": Float64MultiArray, "/arm/gripper": BoolMsg };
  async function armPublish(topic, msg, line) {
    if (topic === "/arm/joint_commands") {
      if (!(msg instanceof PyInstance) || msg.cls !== Float64MultiArray) throw typedError("TypeError", line, "/arm/joint_commands에는 Float64MultiArray 메시지를 보내야 해요.");
      const data = items(msg.attrs.get("data"), line);
      if (data.length !== 3) throw typedError("ValueError", line, "/arm/joint_commands의 data에는 관절 각도 3개(라디안)가 필요해요.");
      armRosState.target = data.map(value => number(value, line, "관절 각도") / Math.PI * 180);
      rosState.published = true;
      return;
    }
    if (topic === "/arm/gripper") {
      if (!(msg instanceof PyInstance) || msg.cls !== BoolMsg) throw typedError("TypeError", line, "/arm/gripper에는 Bool 메시지를 보내야 해요.");
      rosState.published = true;
      await armCall(truthy(msg.attrs.get("data")) ? "arm_grab" : "arm_release", [], line);
    }
  }
  const NodeClass = new PyClass("Node", null, new Map(Object.entries({
    __init__: async (args, line) => {
      if (args[0] instanceof PyInstance) args[0].attrs.set("_node_name", args.length > 1 ? formatValue(args[1]) : "node");
      rosState.nodeMade = true;
      return null;
    },
    get_name: async args => args[0].attrs.get("_node_name") || "node",
    get_logger: async () => logger,
    create_publisher: async (args, line) => {
      const topic = topicName(args[2], line);
      const listened = armLab ? Object.keys(ARM_PUBLISHERS) : [drawLab ? "/turtle1/cmd_vel" : "/cmd_vel"];
      if (!listened.includes(topic)) {
        const guess = closestName(topic, listened);
        say([line + "행 참고: '" + topic + "' 토픽은 이 시뮬레이터에서 듣는 곳이 없어요." + (guess ? " 혹시 '" + guess + "'을(를) 쓰려고 했나요?" : " 로봇은 " + listened.join(", ") + " 토픽을 들어요.")]);
      }
      if (!armLab && topic === "/cmd_vel" && args[1] !== Twist) throw typedError("TypeError", line, "/cmd_vel 퍼블리셔는 Twist 타입으로 만들어야 해요.");
      if (armLab && ARM_PUBLISHERS[topic] && args[1] !== ARM_PUBLISHERS[topic]) throw typedError("TypeError", line, topic + " 퍼블리셔는 " + ARM_PUBLISHERS[topic].name + " 타입으로 만들어야 해요.");
      return makeMsg("Publisher", { topic, publish: async (publishArgs, at) => { if (armLab) await armPublish(topic, publishArgs[0], at); else publish(topic, publishArgs[0], at); return null; } });
    },
    create_subscription: async (args, line) => {
      const topic = topicName(args[2], line);
      if (!KNOWN_SUBSCRIPTIONS[topic]) throw typedError("ValueError", line, drawLab ? "구독할 수 있는 토픽은 /turtle1/pose(Pose)예요." : armLab ? "구독할 수 있는 토픽은 /joint_states(JointState), /arm/box, /arm/target, /arm/tip(Point)이에요." : lineLab ? "구독할 수 있는 토픽은 /line_sensors(Float32MultiArray), /odom(Odometry)이에요." : "구독할 수 있는 토픽은 /scan(LaserScan), /odom(Odometry)이에요.");
      if (args[1] !== KNOWN_SUBSCRIPTIONS[topic]) throw typedError("TypeError", line, topic + " 토픽은 " + KNOWN_SUBSCRIPTIONS[topic].name + " 타입으로 구독해야 해요.");
      if (!isCallable(args[3])) throw typedError("TypeError", line, "create_subscription()의 세 번째 값은 콜백 함수여야 해요.");
      const subscription = { topic, callback: args[3] };
      rosState.subs.push(subscription);
      return makeMsg("Subscription", { topic });
    },
    create_timer: async (args, line) => {
      const period = number(args[1], line, "create_timer() 주기");
      if (!(period >= 0.02)) throw typedError("ValueError", line, "타이머 주기는 0.02초 이상이어야 해요.");
      if (!isCallable(args[2])) throw typedError("TypeError", line, "create_timer()의 두 번째 값은 콜백 함수여야 해요.");
      const timer = { period, callback: args[2], next: rosState.time + period, cancelled: false };
      rosState.timers.push(timer);
      return makeMsg("Timer", { cancel: async () => { timer.cancelled = true; return null; } });
    },
    create_client: async (args, line) => {
      if (drawLab) return drawClient(args, line);
      if (!armLab || args[1] !== MoveTo || topicName(args[2], line) !== "/arm/move_to") throw typedError("ValueError", line, armLab ? "쓸 수 있는 서비스는 create_client(MoveTo, '/arm/move_to')예요." : lineLab ? "라인 트레이서에는 서비스가 없어요. /cmd_vel로 속도를 보내 주세요." : mazeLab ? "미로 로봇에는 서비스가 없어요. /cmd_vel로 Twist를 보내 주세요." : "주행 로봇에는 서비스가 없어요.");
      const callService = async (request, at) => {
        if (!(request instanceof PyInstance) || request.cls !== MoveToRequest) throw typedError("TypeError", at, "MoveTo.Request()를 만들어서 넣어 주세요.");
        const field = key => number(request.attrs.get(key) ?? 0, at, "MoveTo.Request." + key);
        const response = makeMsg("Response", { success: true, message: "" });
        try { await armCall("arm_move_to", [field("x"), field("y"), field("z")], at); }
        catch (error) {
          if (error.fatal) throw error;
          response.attrs.set("success", false);
          response.attrs.set("message", error.message.replace(/^\d+행: /, ""));
        }
        return response;
      };
      return makeMsg("Client", {
        wait_for_service: async () => true,
        service_is_ready: async () => true,
        call: async (callArgs, at) => callService(callArgs[0], at),
        call_async: async (callArgs, at) => {
          const response = await callService(callArgs[0], at);
          return makeMsg("Future", { result: async () => response, done: async () => true });
        }
      });
    },
    destroy_node: async () => null
  })));

  async function armRosStep(dt, line) {
    tick(line);
    if (rosState.subs.length) {
      const st = await armState();
      const messages = {
        "/joint_states": makeMsg("JointState", { name: ["base", "shoulder", "elbow"], position: st.angles.map(value => value * Math.PI / 180), velocity: [0, 0, 0] }),
        "/arm/box": armPoint(st.box),
        "/arm/target": armPoint(st.target),
        "/arm/tip": armPoint(st.tip)
      };
      for (const sub of rosState.subs.slice()) await call(sub.callback, [messages[sub.topic]], {}, line);
    }
    rosState.time += dt;
    for (const timer of rosState.timers) {
      let fired = 0;
      while (!timer.cancelled && !rosState.shutdown && rosState.time + 1e-9 >= timer.next && fired++ < 20) {
        timer.next += timer.period;
        await call(timer.callback, [], {}, line);
      }
    }
    if (rosState.shutdown) return;
    if (armRosState.target) await armCall("arm_servo", armRosState.target.concat([dt]), line);
    else await robot.wait(dt * 1000);
  }

  // Line tracer: /line_sensors and /odom go to subscribers, then /cmd_vel drives the two wheels for dt.
  const LINE_WHEEL_BASE = 50;
  async function lineRosStep(dt, line) {
    tick(line);
    if (rosState.subs.length) {
      const st = await lineState();
      const messages = {
        "/line_sensors": () => makeMsg("Float32MultiArray", { data: st.sensors.slice() }),
        "/odom": () => odomMsg({ x: st.pose[0], y: st.pose[1], a: st.pose[2] })
      };
      for (const sub of rosState.subs.slice()) await call(sub.callback, [messages[sub.topic]()], {}, line);
    }
    rosState.time += dt;
    for (const timer of rosState.timers) {
      let fired = 0;
      while (!timer.cancelled && !rosState.shutdown && rosState.time + 1e-9 >= timer.next && fired++ < 20) {
        timer.next += timer.period;
        await call(timer.callback, [], {}, line);
      }
    }
    if (rosState.shutdown) return;
    const { v, w } = rosState.cmd;
    await lineDrive(v - w * LINE_WHEEL_BASE / 2, v + w * LINE_WHEEL_BASE / 2, dt, line);
  }

  // Maze: /scan (LaserScan, ranges [right, front, left] in px) and /odom go to subscribers; each new
  // Twist on /cmd_vel is one action: turn 90 degrees if angular.z is not 0, then one cell forward if linear.x > 0.
  async function mazeRosStep(dt, line) {
    tick(line);
    if (rosState.subs.length) {
      const st = await mazeState();
      const messages = {
        "/scan": () => makeMsg("LaserScan", { ranges: st.distances.slice().reverse(), angle_min: -Math.PI / 2, angle_max: Math.PI / 2, angle_increment: Math.PI / 2, range_min: 0, range_max: 800 }),
        "/odom": () => odomMsg({ x: 75 + st.cell[0] * 50, y: 75 + st.cell[1] * 50, a: st.heading })
      };
      for (const sub of rosState.subs.slice()) await call(sub.callback, [messages[sub.topic]()], {}, line);
    }
    rosState.time += dt;
    for (const timer of rosState.timers) {
      let fired = 0;
      while (!timer.cancelled && !rosState.shutdown && rosState.time + 1e-9 >= timer.next && fired++ < 20) {
        timer.next += timer.period;
        await call(timer.callback, [], {}, line);
      }
    }
    if (rosState.shutdown) return;
    const { v, w } = rosState.cmd;
    if (!rosState.fresh || (!v && !w)) { rosState.fresh = false; await robot.wait(dt * 1000); return; }
    rosState.fresh = false;
    if (v < 0) throw typedError("ValueError", line, "미로 로봇은 뒤로 갈 수 없어요. angular.z로 돌아선 다음 linear.x를 양수로 보내 주세요.");
    if (w) await mazeCall("maze_turn", [w > 0 ? "left" : "right"], line);
    if (v > 0) await mazeCall("maze_forward", [1], line);
  }

  // Drawing: /turtle1/pose goes to subscribers, then the last Twist moves the robot for dt (the pen draws).
  async function drawRosStep(dt, line) {
    tick(line);
    if (rosState.subs.length) {
      const st = await drawState();
      const theta = -st.pose[2] * Math.PI / 180;
      const msg = makeMsg("Pose", { x: st.pose[0], y: 540 - st.pose[1], theta: Math.atan2(Math.sin(theta), Math.cos(theta)), linear_velocity: rosState.cmd.v, angular_velocity: rosState.cmd.w });
      for (const sub of rosState.subs.slice()) await call(sub.callback, [msg], {}, line);
    }
    rosState.time += dt;
    for (const timer of rosState.timers) {
      let fired = 0;
      while (!timer.cancelled && !rosState.shutdown && rosState.time + 1e-9 >= timer.next && fired++ < 20) {
        timer.next += timer.period;
        await call(timer.callback, [], {}, line);
      }
    }
    if (rosState.shutdown) return;
    const { v, w } = rosState.cmd;
    if (v || w) { drawRos.idle = 0; await drawCall("draw_velocity", [v, w, dt], line); }
    else { drawRos.idle += dt; await robot.wait(dt * 1000); }
  }

  async function rosStep(dt, line) {
    if (drawLab) return drawRosStep(dt, line);
    if (armLab) return armRosStep(dt, line);
    if (lineLab) return lineRosStep(dt, line);
    if (mazeLab) return mazeRosStep(dt, line);
    tick(line);
    if (rosState.subs.some(sub => sub.topic === "/scan")) {
      const msg = scanMsg(await robot.sense());
      for (const sub of rosState.subs.filter(item => item.topic === "/scan")) await call(sub.callback, [msg], {}, line);
    }
    if (rosState.subs.some(sub => sub.topic === "/odom")) {
      const msg = odomMsg(await robot.pose());
      for (const sub of rosState.subs.filter(item => item.topic === "/odom")) await call(sub.callback, [msg], {}, line);
    }
    rosState.time += dt;
    for (const timer of rosState.timers) {
      let fired = 0;
      while (!timer.cancelled && !rosState.shutdown && rosState.time + 1e-9 >= timer.next && fired++ < 20) {
        timer.next += timer.period;
        await call(timer.callback, [], {}, line);
      }
    }
    if (rosState.shutdown) return;
    await robot.drive(rosState.cmd.v, rosState.cmd.w, dt);
  }

  const rclpy = {
    init: async () => { rosState.shutdown = false; return null; },
    ok: async () => !rosState.shutdown,
    shutdown: async () => { rosState.shutdown = true; return null; },
    spin_once: async (args, line, kwargs) => {
      rosState.spun = true;
      const timeout = kwargs.timeout_sec !== undefined ? number(kwargs.timeout_sec, line, "timeout_sec") : SPIN_DT;
      await rosStep(Math.max(0.02, Math.min(0.5, timeout)), line);
      return null;
    },
    spin: async (args, line) => {
      rosState.spun = true;
      if (!(args[0] instanceof PyInstance)) throw typedError("TypeError", line, "rclpy.spin()에는 노드를 넣어야 해요.");
      let warned = false;
      while (!rosState.shutdown) {
        await rosStep(SPIN_DT, line);
        if (drawLab && rosState.published && drawRos.idle >= 3) {
          say(["로봇이 3초 동안 멈춰 있어서 spin을 마쳤어요."]);
          break;
        }
        if (drawLab ? false : armLab ? (await armState()).done : lineLab ? (await lineState()).done : mazeLab ? (await mazeState()).done : await robot.atGoal()) {
          say([armLab ? "상자를 목표 구역에 옮겨서 spin을 마쳤어요." : lineLab ? "한 바퀴를 돌아서 spin을 마쳤어요." : mazeLab ? "출구에 도착해서 spin을 마쳤어요." : "목표에 도착해서 spin을 마쳤어요."]);
          break;
        }
        if (!warned && !rosState.published && rosState.time >= 2) {
          warned = true;
          say([armLab ? "아직 로봇팔에 보낸 명령이 없어요. /arm/joint_commands, /arm/gripper 퍼블리셔나 /arm/move_to 서비스를 써 보세요." : drawLab ? "/turtle1/cmd_vel에 아직 Twist 메시지가 없어요. create_publisher(Twist, '/turtle1/cmd_vel', 10)과 publish()를 확인해 보세요." : "/cmd_vel에 아직 Twist 메시지가 없어요. create_publisher()와 publish()를 확인해 보세요."]);
        }
      }
      return null;
    }
  };
  rclpy.node = { Node: NodeClass };

  const ExceptionClass = new PyClass("Exception", null, new Map(Object.entries({
    __init__: async args => { if (args[0] instanceof PyInstance) args[0].attrs.set("args", tuple(args.slice(1))); return null; }
  })));
  const exceptionClasses = { Exception: ExceptionClass, BaseException: ExceptionClass };
  for (const name of ["ValueError", "TypeError", "KeyError", "IndexError", "ZeroDivisionError", "NameError", "AttributeError", "RuntimeError", "AssertionError", "StopIteration", "NotImplementedError"]) {
    exceptionClasses[name] = new PyClass(name, ExceptionClass, new Map());
  }
  const isException = cls => { for (let current = cls; current; current = current.base) if (current === ExceptionClass) return true; return false; };
  const makeException = (name, message) => {
    const instance = new PyInstance(exceptionClasses[name] || exceptionClasses.RuntimeError);
    instance.attrs.set("args", tuple(message === undefined ? [] : [message]));
    return instance;
  };
  const toPyException = error => {
    if (error instanceof RaiseSignal) return error.instance;
    if (!(error instanceof Error) || error.fatal || error.message === "Execution stopped") return null;
    return makeException(error.pyType || "RuntimeError", error.message.replace(/^\d+행: /, ""));
  };
  const handling = [];
  const parseNumber = (value, line, what) => {
    if (typeof value !== "string") return value;
    const parsed = value.trim() === "" ? NaN : Number(value);
    if (Number.isNaN(parsed)) throw typedError("ValueError", line, what + "에 숫자로 바꿀 수 없는 문자열 " + formatValue(value, true) + "이 들어왔어요.");
    return parsed;
  };
  const applySpec = (value, spec) => {
    const fixed = spec.match(/^\.(\d+)f$/);
    if (fixed && typeof value === "number") return value.toFixed(Number(fixed[1]));
    if (spec === "d" && typeof value === "number") return String(Math.trunc(value));
    return formatValue(value);
  };
  const formatString = (text, args, kwargs, line) => {
    let auto = 0;
    return text.replace(/\{\{|\}\}|\{([^{}]*)\}/g, (match, field) => {
      if (match === "{{") return "{";
      if (match === "}}") return "}";
      const colon = field.indexOf(":");
      const name = colon >= 0 ? field.slice(0, colon) : field;
      const spec = colon >= 0 ? field.slice(colon + 1) : "";
      let value;
      if (name === "") value = args[auto++];
      else if (/^\d+$/.test(name)) value = args[Number(name)];
      else if (Object.prototype.hasOwnProperty.call(kwargs, name)) value = kwargs[name];
      else throw typedError("KeyError", line, "format()에 '" + name + "' 값이 없어요.");
      if (value === undefined) throw typedError("IndexError", line, "format()에 넣을 값이 모자라요.");
      return applySpec(value, spec);
    });
  };
  function percentFormat(text, values, line) {
    const list = values instanceof PyTuple ? Array.from(values) : [values];
    let index = 0;
    const out = text.replace(/%(\.\d+)?([sdif%])/g, (match, precision, kind) => {
      if (kind === "%") return "%";
      if (index >= list.length) throw typedError("TypeError", line, "% 포맷에 넣을 값이 모자라요.");
      const value = list[index++];
      if (kind === "s") return formatValue(value);
      const n = number(value, line, "% 포맷");
      if (kind === "d" || kind === "i") return String(Math.trunc(n));
      return n.toFixed(precision ? Number(precision.slice(1)) : 6);
    });
    if (index < list.length) throw typedError("TypeError", line, "% 포맷에 값이 너무 많아요.");
    return out;
  }

  const builtins = new Map(Object.entries({
    ...exceptionClasses,
    __name__: "__main__",
    print: async (args, line, kwargs) => { say(args, typeof kwargs.sep === "string" ? kwargs.sep : " "); return null; },
    len: async (args, line) => {
      if (typeof args[0] === "string" || Array.isArray(args[0])) return args[0].length;
      if (args[0] instanceof PyDict) return args[0].map.size;
      throw Error(line + "행: len()에는 리스트, 튜플, 문자열, 딕셔너리가 필요해요.");
    },
    abs: async (args, line) => Math.abs(number(args[0], line, "abs()")),
    min: async (args, line) => Math.min(...nums(args.length === 1 ? items(args[0], line) : args, line, "min")),
    max: async (args, line) => Math.max(...nums(args.length === 1 ? items(args[0], line) : args, line, "max")),
    sum: async (args, line) => nums(items(args[0] || [], line), line, "sum").reduce((a, b) => a + b, 0),
    round: async (args, line) => {
      const digits = args[1] === undefined || args[1] === null ? 0 : number(args[1], line, "round()");
      const factor = 10 ** digits;
      return Math.round(number(args[0], line, "round()") * factor) / factor;
    },
    int: async (args, line) => Math.trunc(number(parseNumber(args[0], line, "int()"), line, "int()")),
    float: async (args, line) => number(parseNumber(args[0], line, "float()"), line, "float()"),
    str: async args => formatValue(args[0]),
    bool: async args => truthy(args[0]),
    list: async (args, line) => (args.length ? items(args[0], line) : []),
    tuple: async (args, line) => tuple(args.length ? items(args[0], line) : []),
    dict: async (args, line, kwargs) => {
      const dict = new PyDict();
      if (args[0] instanceof PyDict) for (const [key, value] of args[0].map.values()) dictSet(dict, key, value, line);
      else if (args.length) for (const pair of items(args[0], line)) {
        const kv = items(pair, line);
        if (kv.length !== 2) throw Error(line + "행: dict()에는 (키, 값) 쌍이 필요해요.");
        dictSet(dict, kv[0], kv[1], line);
      }
      for (const [key, value] of Object.entries(kwargs)) dictSet(dict, key, value, line);
      return dict;
    },
    range: async (args, line) => {
      const [a, b, c] = nums(args, line, "range");
      const start = args.length > 1 ? a : 0;
      const stop = args.length > 1 ? b : a;
      const step = args.length > 2 ? c : 1;
      if (!step) throw Error(line + "행: range()의 간격은 0이 될 수 없어요.");
      const out = [];
      for (let i = start; step > 0 ? i < stop : i > stop; i += step) {
        out.push(i);
        if (out.length > 100000) throw Error(line + "행: range()가 너무 커요.");
      }
      return out;
    },
    enumerate: async (args, line, kwargs) => {
      const start = args[1] !== undefined ? number(args[1], line, "enumerate()") : kwargs.start !== undefined ? number(kwargs.start, line, "enumerate()") : 0;
      return items(args[0], line).map((item, i) => tuple([start + i, item]));
    },
    zip: async (args, line) => {
      const lists = args.map(arg => items(arg, line));
      const length = lists.length ? Math.min(...lists.map(list => list.length)) : 0;
      return Array.from({ length }, (_, i) => tuple(lists.map(list => list[i])));
    },
    sorted: async (args, line, kwargs) => sortItems(items(args[0], line), kwargs, line),
    reversed: async (args, line) => items(args[0], line).reverse(),
    pow: async (args, line) => number(args[0], line, "pow()") ** number(args[1], line, "pow()"),
    hasattr: async (args, line) => { try { getAttr(args[0], String(args[1]), line); return true; } catch (error) { if (error.pyType === "AttributeError") return false; throw error; } },
    getattr: async (args, line) => {
      try { return getAttr(args[0], String(args[1]), line); }
      catch (error) { if (error.pyType === "AttributeError" && args.length > 2) return args[2]; throw error; }
    },
    setattr: async (args, line) => {
      if (!(args[0] instanceof PyInstance)) throw typedError("TypeError", line, "setattr()은 객체에만 쓸 수 있어요.");
      args[0].attrs.set(String(args[1]), args[2]);
      return null;
    },
    isinstance: async (args, line) => {
      const value = args[0];
      const kinds = args[1] instanceof PyTuple ? Array.from(args[1]) : [args[1]];
      return kinds.some(kind => {
        if (kind instanceof PyClass) {
          if (!(value instanceof PyInstance)) return false;
          for (let cls = value.cls; cls; cls = cls.base) if (cls === kind) return true;
          return false;
        }
        if (kind === builtins.get("int")) return typeof value === "number" && Number.isInteger(value);
        if (kind === builtins.get("float")) return typeof value === "number";
        if (kind === builtins.get("str")) return typeof value === "string";
        if (kind === builtins.get("bool")) return typeof value === "boolean";
        if (kind === builtins.get("list")) return Array.isArray(value) && !(value instanceof PyTuple);
        if (kind === builtins.get("tuple")) return value instanceof PyTuple;
        if (kind === builtins.get("dict")) return value instanceof PyDict;
        throw Error(line + "행: isinstance()의 두 번째 값은 클래스여야 해요.");
      });
    },
    math: {
      pi: Math.PI, inf: Infinity,
      sqrt: async (args, line) => Math.sqrt(number(args[0], line, "sqrt()")),
      floor: async (args, line) => Math.floor(number(args[0], line, "floor()")),
      ceil: async (args, line) => Math.ceil(number(args[0], line, "ceil()")),
      sin: async (args, line) => Math.sin(number(args[0], line, "sin()")),
      cos: async (args, line) => Math.cos(number(args[0], line, "cos()")),
      atan2: async (args, line) => Math.atan2(...nums(args, line, "atan2")),
      hypot: async (args, line) => Math.hypot(...nums(args, line, "hypot")),
      radians: async (args, line) => number(args[0], line, "radians()") * Math.PI / 180,
      degrees: async (args, line) => number(args[0], line, "degrees()") * 180 / Math.PI
    },
    time: { sleep },
    asyncio: { sleep },
    ...(ros && armLab
      ? {
          rclpy,
          Node: NodeClass,
          Float64MultiArray, Bool: BoolMsg, JointState, Point, MoveTo,
          std_msgs: { msg: { Float64MultiArray, Bool: BoolMsg } },
          sensor_msgs: { msg: { JointState } },
          geometry_msgs: { msg: { Point } },
          arm_interfaces: { srv: { MoveTo } }
        }
      : ros && drawLab
      ? {
          rclpy,
          Node: NodeClass,
          Twist, Vector3, Pose: TurtlePose, SetPen, TeleportAbsolute,
          geometry_msgs: { msg: { Twist, Vector3 } },
          turtlesim: { msg: { Pose: TurtlePose }, srv: { SetPen, TeleportAbsolute } }
        }
      : ros && lineLab
      ? {
          rclpy,
          Node: NodeClass,
          Twist, Vector3, Odometry, Float32MultiArray,
          geometry_msgs: { msg: { Twist, Vector3 } },
          std_msgs: { msg: { Float32MultiArray } },
          nav_msgs: { msg: { Odometry } }
        }
      : ros
      ? {
          rclpy,
          Node: NodeClass,
          Twist, Vector3, LaserScan, Odometry,
          geometry_msgs: { msg: { Twist, Vector3 } },
          sensor_msgs: { msg: { LaserScan } },
          nav_msgs: { msg: { Odometry } }
        }
      : armLab ? { arm: armApi } : lineLab ? { line: lineApi } : mazeLab ? { maze: mazeApi } : drawLab ? { pen: drawApi } : { robot: robotApi })
  }));

  async function sortItems(list, kwargs, line) {
    const keys = [];
    for (const item of list) keys.push(kwargs.key ? await call(kwargs.key, [item], {}, line) : item);
    const order = list.map((item, i) => i);
    order.sort((a, b) => (compare("<", keys[a], keys[b], line) ? -1 : compare("<", keys[b], keys[a], line) ? 1 : 0));
    const out = order.map(i => list[i]);
    return kwFlag(kwargs, "reverse") ? out.reverse() : out;
  }

  const globals = { vars: new Map(), parent: null };
  const lookup = (scope, name, line) => {
    for (let current = scope; current; current = current.parent) if (current.vars.has(name)) return current.vars.get(name);
    if (builtins.has(name)) return builtins.get(name);
    if (armLab && ros && name === "arm") throw typedError("NameError", line, "ROS 2 모드에서는 arm 대신 /arm/joint_commands 토픽이나 /arm/move_to 서비스로 움직여요. '예제 불러오기'로 구조를 확인해 보세요.");
    if (armLab && name === "robot") throw typedError("NameError", line, "로봇팔 실험에서는 robot 대신 arm을 써요. 예: arm.move_to(x, y), arm.grab()");
    if (lineLab && ros && name === "line") throw typedError("NameError", line, "ROS 2 모드에서는 line 대신 /line_sensors를 구독하고 /cmd_vel에 Twist를 보내서 움직여요. '예제 불러오기'로 구조를 확인해 보세요.");
    if (lineLab && (name === "robot" || name === "arm")) throw typedError("NameError", line, ros ? "ROS 2 모드에서는 " + name + " 대신 /line_sensors를 구독하고 /cmd_vel에 Twist를 보내서 움직여요." : "라인 트레이서 실험에서는 " + name + " 대신 line을 써요. 예: line.sensors(), line.drive(120, 120)");
    if (drawLab && ros && name === "pen") throw typedError("NameError", line, "ROS 2 모드에서는 pen 대신 /turtle1/cmd_vel에 Twist를 보내고 /turtle1/set_pen 서비스로 펜을 바꿔요. '예제 불러오기'로 구조를 확인해 보세요.");
    if (drawLab && ["robot", "arm", "line", "maze"].includes(name)) throw typedError("NameError", line, ros ? "ROS 2 모드에서는 " + name + " 대신 /turtle1/cmd_vel에 Twist를 보내서 움직여요." : "그림 그리기 실험에서는 " + name + " 대신 pen을 써요. 예: pen.forward(100), pen.right(90)");
    if (!drawLab && name === "pen") throw typedError("NameError", line, "pen은 그림 그리기 실험에서 쓰는 명령이에요.");
    if (mazeLab && ros && name === "maze") throw typedError("NameError", line, "ROS 2 모드에서는 maze 대신 /scan을 구독하고 /cmd_vel에 Twist를 보내서 움직여요. '예제 불러오기'로 구조를 확인해 보세요.");
    if (mazeLab && ["robot", "arm", "line"].includes(name)) throw typedError("NameError", line, ros ? "ROS 2 모드에서는 " + name + " 대신 /scan을 구독하고 /cmd_vel에 Twist를 보내서 움직여요." : "미로 탐색 실험에서는 " + name + " 대신 maze를 써요. 예: maze.forward(), maze.wall_front()");
    if (!mazeLab && name === "maze") throw typedError("NameError", line, "maze는 미로 탐색 실험에서 쓰는 명령이에요.");
    if (!lineLab && name === "line") throw typedError("NameError", line, "line은 라인 트레이서 실험에서 쓰는 명령이에요.");
    if (!armLab && name === "arm") throw typedError("NameError", line, "arm은 로봇팔 실험에서 쓰는 명령이에요. 주행 로봇은 robot.forward()처럼 써 주세요.");
    if (ros && name === "robot") throw typedError("NameError", line, "ROS 2 모드에서는 robot 대신 /cmd_vel 토픽에 Twist를 보내서 움직여요. '예제 불러오기'로 구조를 확인해 보세요.");
    if (!ros && ["rclpy", "Node", "Twist", "LaserScan", "Odometry"].includes(name)) throw typedError("NameError", line, "'" + name + "'은(는) ROS 2 모드에서 쓸 수 있어요. Python 모드에서는 " + (drawLab ? "pen.forward()" : mazeLab ? "maze.forward()" : lineLab ? "line.drive()" : armLab ? "arm.move_to()" : "robot.forward()") + " 같은 명령을 써 주세요.");
    const known = [];
    for (let current = scope; current; current = current.parent) known.push(...current.vars.keys());
    const guess = closestName(name, known.concat(Array.from(builtins.keys())));
    throw typedError("NameError", line, "'" + name + "'이(가) 정의되지 않았어요." + (guess ? " 혹시 '" + guess + "'을(를) 쓰려고 했나요?" : ""));
  };
  const setVar = (scope, name, value) => {
    if (scope.globalNames && scope.globalNames.has(name)) globals.vars.set(name, value);
    else scope.vars.set(name, value);
  };

  function binary(op, a, b, line) {
    if (op === "+") {
      if (typeof a === "number" && typeof b === "number") return a + b;
      if (typeof a === "string" && typeof b === "string") return a + b;
      if (Array.isArray(a) && Array.isArray(b)) {
        if ((a instanceof PyTuple) !== (b instanceof PyTuple)) throw typedError("TypeError", line, "리스트와 튜플은 더할 수 없어요.");
        const joined = Array.from(a).concat(Array.from(b));
        return a instanceof PyTuple ? tuple(joined) : joined;
      }
      throw typedError("TypeError", line, formatValue(a, true) + "와(과) " + formatValue(b, true) + "는 더할 수 없어요. 문자열과 숫자를 합치려면 str()을 써 주세요.");
    }
    if (op === "*" && (typeof a === "string" || Array.isArray(a)) && Number.isInteger(b)) {
      if (typeof a === "string") return a.repeat(Math.max(0, b));
      const repeated = Array.from({ length: Math.max(0, b) }, () => Array.from(a)).flat();
      return a instanceof PyTuple ? tuple(repeated) : repeated;
    }
    if (op === "%" && typeof a === "string") return percentFormat(a, b, line);
    number(a, line, "'" + op + "' 연산");
    number(b, line, "'" + op + "' 연산");
    if ((op === "/" || op === "//" || op === "%") && b === 0) throw typedError("ZeroDivisionError", line, "0으로 나눌 수 없어요.");
    switch (op) {
      case "-": return a - b;
      case "*": return a * b;
      case "/": return a / b;
      case "//": return Math.floor(a / b);
      case "%": return ((a % b) + b) % b;
      case "**": return a ** b;
    }
    throw Error(line + "행: 지원하지 않는 연산이에요.");
  }

  function compare(op, a, b, line) {
    switch (op) {
      case "==": return sameValue(a, b);
      case "!=": return !sameValue(a, b);
      case "is": return a === b;
      case "is not": return a !== b;
      case "in": case "not in": {
        let found;
        if (b instanceof PyDict) found = b.map.has(dictKey(a, line));
        else if (Array.isArray(b)) found = b.some(item => sameValue(item, a));
        else if (typeof b === "string") found = b.includes(a);
        else throw typedError("TypeError", line, "'in' 오른쪽에는 리스트, 튜플, 문자열, 딕셔너리가 필요해요.");
        return op === "in" ? found : !found;
      }
    }
    if (Array.isArray(a) && Array.isArray(b)) {
      for (let i = 0; i < Math.min(a.length, b.length); i++) {
        if (sameValue(a[i], b[i])) continue;
        return compare(op, a[i], b[i], line);
      }
      return compare(op, a.length, b.length, line);
    }
    const kind = value => (typeof value === "boolean" ? "number" : typeof value);
    if (!((kind(a) === "number" && kind(b) === "number") || (typeof a === "string" && typeof b === "string"))) {
      throw typedError("TypeError", line, formatValue(a, true) + "와(과) " + formatValue(b, true) + "는 크기를 비교할 수 없어요.");
    }
    return op === "<" ? a < b : op === ">" ? a > b : op === "<=" ? a <= b : a >= b;
  }

  function seqIndex(seq, index, line) {
    if (typeof index === "boolean") index = Number(index);
    if (!Number.isInteger(index)) throw typedError("TypeError", line, "번호는 정수여야 해요.");
    const at = index < 0 ? seq.length + index : index;
    if (at < 0 || at >= seq.length) throw typedError("IndexError", line, index + "번 칸은 없어요. (길이 " + seq.length + ")");
    return at;
  }

  function sliceOf(seq, start, stop, step, line) {
    const length = seq.length;
    const by = step === null ? 1 : number(step, line, "슬라이스 간격");
    if (!Number.isInteger(by) || by === 0) throw Error(line + "행: 슬라이스 간격은 0이 아닌 정수여야 해요.");
    const clamp = (value, fallback) => {
      if (value === null) return fallback;
      let at = number(value, line, "슬라이스 번호");
      if (!Number.isInteger(at)) throw Error(line + "행: 슬라이스 번호는 정수여야 해요.");
      if (at < 0) at += length;
      return by > 0 ? Math.min(Math.max(at, 0), length) : Math.min(Math.max(at, -1), length - 1);
    };
    const from = clamp(start, by > 0 ? 0 : length - 1);
    const to = clamp(stop, by > 0 ? length : -1);
    const picked = [];
    for (let i = from; by > 0 ? i < to : i > to; i += by) picked.push(seq[i]);
    if (typeof seq === "string") return picked.join("");
    return seq instanceof PyTuple ? tuple(picked) : picked;
  }

  function classLookup(cls, name) {
    for (let current = cls; current; current = current.base) if (current.attrs.has(name)) return { value: current.attrs.get(name) };
    return null;
  }
  const isCallable = value => typeof value === "function" || Boolean(value && value.def) || value instanceof PyClass;
  const bind = (fn, self) => async (args, line, kwargs) => call(fn, [self, ...args], kwargs || {}, line);

  function methodOf(target, name, line) {
    if (typeof target === "string") {
      const text = target;
      const methods = {
        upper: async () => text.toUpperCase(),
        lower: async () => text.toLowerCase(),
        strip: async () => text.trim(),
        split: async args => (args.length && args[0] !== null ? text.split(String(args[0])) : text.trim().split(/\s+/).filter(Boolean)),
        join: async (args, at) => items(args[0], at).map(item => {
          if (typeof item !== "string") throw Error(at + "행: join()에는 문자열만 넣을 수 있어요.");
          return item;
        }).join(text),
        replace: async args => text.split(String(args[0])).join(String(args[1])),
        startswith: async args => text.startsWith(String(args[0])),
        endswith: async args => text.endsWith(String(args[0])),
        find: async args => text.indexOf(String(args[0])),
        count: async args => text.split(String(args[0])).length - 1,
        format: async (args, at, kwargs) => formatString(text, args, kwargs || {}, at)
      };
      return methods[name];
    }
    if (Array.isArray(target)) {
      const list = target;
      const readOnly = {
        index: async (args, at) => {
          const found = list.findIndex(item => sameValue(item, args[0]));
          if (found < 0) throw typedError("ValueError", at, formatValue(args[0], true) + "이(가) 목록에 없어요.");
          return found;
        },
        count: async args => list.filter(item => sameValue(item, args[0])).length
      };
      if (readOnly[name]) return readOnly[name];
      if (list instanceof PyTuple) return undefined;
      const methods = {
        append: async args => { list.push(args[0]); return null; },
        extend: async (args, at) => { list.push(...items(args[0], at)); return null; },
        insert: async (args, at) => {
          let index = number(args[0], at, "insert()");
          if (index < 0) index = Math.max(0, list.length + index);
          list.splice(Math.min(index, list.length), 0, args[1]);
          return null;
        },
        pop: async (args, at) => {
          if (!list.length) throw typedError("IndexError", at, "빈 리스트에서는 pop()할 수 없어요.");
          return list.splice(seqIndex(list, args.length ? args[0] : -1, at), 1)[0];
        },
        remove: async (args, at) => {
          const found = list.findIndex(item => sameValue(item, args[0]));
          if (found < 0) throw typedError("ValueError", at, formatValue(args[0], true) + "이(가) 리스트에 없어요.");
          list.splice(found, 1);
          return null;
        },
        clear: async () => { list.length = 0; return null; },
        copy: async () => list.slice(),
        reverse: async () => { list.reverse(); return null; },
        sort: async (args, at, kwargs) => { const sortedItems = await sortItems(list, kwargs || {}, at); list.splice(0, list.length, ...sortedItems); return null; }
      };
      return methods[name];
    }
    if (target instanceof PyDict) {
      const dict = target;
      const methods = {
        keys: async () => Array.from(dict.map.values(), ([key]) => key),
        values: async () => Array.from(dict.map.values(), ([, value]) => value),
        items: async () => Array.from(dict.map.values(), ([key, value]) => tuple([key, value])),
        get: async (args, at) => {
          const entry = dict.map.get(dictKey(args[0], at));
          return entry ? entry[1] : args.length > 1 ? args[1] : null;
        },
        pop: async (args, at) => {
          const key = dictKey(args[0], at);
          const entry = dict.map.get(key);
          if (!entry) {
            if (args.length > 1) return args[1];
            throw Error(at + "행: 딕셔너리에 " + formatValue(args[0], true) + " 키가 없어요.");
          }
          dict.map.delete(key);
          return entry[1];
        },
        setdefault: async (args, at) => {
          const entry = dict.map.get(dictKey(args[0], at));
          if (entry) return entry[1];
          const value = args.length > 1 ? args[1] : null;
          dictSet(dict, args[0], value, at);
          return value;
        },
        update: async (args, at, kwargs) => {
          if (args[0] instanceof PyDict) for (const [key, value] of args[0].map.values()) dictSet(dict, key, value, at);
          for (const [key, value] of Object.entries(kwargs || {})) dictSet(dict, key, value, at);
          return null;
        },
        clear: async () => { dict.map.clear(); return null; },
        copy: async () => { const copy = new PyDict(); for (const [key, entry] of dict.map) copy.map.set(key, entry.slice()); return copy; }
      };
      return methods[name];
    }
    return undefined;
  }

  function getAttr(target, name, line) {
    if (target instanceof PyInstance) {
      if (target.attrs.has(name)) return target.attrs.get(name);
      const found = classLookup(target.cls, name);
      if (found) return isCallable(found.value) && !(found.value instanceof PyClass) ? bind(found.value, target) : found.value;
      throw typedError("AttributeError", line, target.cls.name + " 객체에는 '" + name + "' 속성이 없어요.");
    }
    if (target instanceof PyClass) {
      const found = classLookup(target, name);
      if (found) return found.value;
      throw typedError("AttributeError", line, target.name + " 클래스에는 '" + name + "'이(가) 없어요.");
    }
    if (target instanceof SuperProxy) {
      const found = classLookup(target.cls, name);
      if (found) return isCallable(found.value) ? bind(found.value, target.self) : found.value;
      throw Error(line + "행: 부모 클래스에 '" + name + "'이(가) 없어요.");
    }
    const method = methodOf(target, name, line);
    if (method) return method;
    if (isPlainObject(target) && Object.prototype.hasOwnProperty.call(target, name)) return target[name];
    const apiName = new Map([[robotApi, "robot"], [armApi, "arm"], [lineApi, "line"], [mazeApi, "maze"], [drawApi, "pen"]]).get(target);
    const guess = isPlainObject(target) ? closestName(name, Object.keys(target)) : "";
    throw typedError("AttributeError", line, (apiName || "이 객체") + "에는 '" + name + "'이(가) 없어요." + (guess ? " 혹시 '" + guess + "'을(를) 쓰려고 했나요?" : ""));
  }

  async function call(fn, args, kwargs, line) {
    if (typeof fn === "function") return fn(args, line, kwargs);
    if (fn instanceof PyClass) {
      const instance = new PyInstance(fn);
      const init = classLookup(fn, "__init__");
      if (init) await call(init.value, [instance, ...args], kwargs, line);
      else if (args.length) throw Error(line + "행: " + fn.name + "()는 값을 받지 않아요. __init__을 만들어 주세요.");
      return instance;
    }
    if (fn && fn.def) {
      if (++callDepth > CALL_DEPTH_LIMIT) { callDepth--; throw fatalError(line + "행: 함수 호출이 너무 깊어요."); }
      const parent = fn.closure.isClass ? fn.closure.parent : fn.closure;
      const scope = { vars: new Map(), parent, globalNames: new Set() };
      if (fn.owner) { scope.vars.set("__class__", fn.owner); scope.vars.set("__self__", args[0]); }
      let next = 0;
      const used = new Set();
      fn.def.params.forEach((param, i) => {
        if (param.kind === "star") { scope.vars.set(param.name, tuple(args.slice(next))); next = args.length; return; }
        if (param.kind === "dstar") return;
        if (next < args.length) { scope.vars.set(param.name, args[next++]); return; }
        if (Object.prototype.hasOwnProperty.call(kwargs, param.name)) { scope.vars.set(param.name, kwargs[param.name]); used.add(param.name); return; }
        if (fn.defaults[i] !== undefined) { scope.vars.set(param.name, fn.defaults[i]); return; }
        throw typedError("TypeError", line, fn.def.name + "()에 '" + param.name + "' 값이 필요해요.");
      });
      if (next < args.length) throw typedError("TypeError", line, fn.def.name + "()에 값이 너무 많아요.");
      const extra = Object.keys(kwargs).filter(key => !used.has(key));
      const dstar = fn.def.params.find(param => param.kind === "dstar");
      if (dstar) {
        const rest = new PyDict();
        extra.forEach(key => dictSet(rest, key, kwargs[key], line));
        scope.vars.set(dstar.name, rest);
      } else if (extra.length) throw typedError("TypeError", line, fn.def.name + "()에는 '" + extra[0] + "'이라는 매개변수가 없어요.");
      try { await execBlock(fn.def.body, scope); return null; }
      catch (signal) {
        if (signal instanceof ReturnSignal) return signal.value;
        if (signal instanceof BreakSignal || signal instanceof ContinueSignal) throw Error(line + "행: break/continue는 반복문 안에서만 쓸 수 있어요.");
        throw signal;
      } finally { callDepth--; }
    }
    throw Error(line + "행: " + formatValue(fn, true) + "은(는) 호출할 수 없는 값이에요.");
  }

  async function evaluate(node, scope) {
    switch (node.type) {
      case "Const": return node.value;
      case "Name": return lookup(scope, node.name, node.line);
      case "List": case "Tuple": {
        const out = [];
        for (const item of node.items) out.push(await evaluate(item, scope));
        return node.type === "Tuple" ? tuple(out) : out;
      }
      case "Dict": {
        const dict = new PyDict();
        for (let i = 0; i < node.keys.length; i++) dictSet(dict, await evaluate(node.keys[i], scope), await evaluate(node.values[i], scope), node.line);
        return dict;
      }
      case "Concat": {
        let text = "";
        for (const part of node.parts) text += formatValue(await evaluate(part, scope));
        return text;
      }
      case "Format": {
        return applySpec(await evaluate(node.expr, scope), node.spec);
      }
      case "Ternary": return truthy(await evaluate(node.test, scope)) ? evaluate(node.body, scope) : evaluate(node.orelse, scope);
      case "Or": { const left = await evaluate(node.left, scope); return truthy(left) ? left : evaluate(node.right, scope); }
      case "And": { const left = await evaluate(node.left, scope); return truthy(left) ? evaluate(node.right, scope) : left; }
      case "Not": return !truthy(await evaluate(node.operand, scope));
      case "Unary": {
        const value = number(await evaluate(node.operand, scope), node.line, "부호");
        return node.op === "-" ? -value : value;
      }
      case "Bin": return binary(node.op, await evaluate(node.left, scope), await evaluate(node.right, scope), node.line);
      case "Compare": {
        let left = await evaluate(node.first, scope);
        for (let i = 0; i < node.ops.length; i++) {
          const right = await evaluate(node.rights[i], scope);
          if (!compare(node.ops[i], left, right, node.line)) return false;
          left = right;
        }
        return true;
      }
      case "Index": {
        const target = await evaluate(node.target, scope);
        const index = await evaluate(node.index, scope);
        if (target instanceof PyDict) return dictGet(target, index, node.line);
        if (Array.isArray(target) || typeof target === "string") return target[seqIndex(target, index, node.line)];
        throw Error(node.line + "행: 리스트, 튜플, 문자열, 딕셔너리에만 [ ]를 쓸 수 있어요.");
      }
      case "Slice": {
        const target = await evaluate(node.target, scope);
        if (!Array.isArray(target) && typeof target !== "string") throw Error(node.line + "행: 슬라이스는 리스트, 튜플, 문자열에만 쓸 수 있어요.");
        const part = async value => (value ? evaluate(value, scope) : null);
        return sliceOf(target, await part(node.lower), await part(node.upper), await part(node.step), node.line);
      }
      case "Attr": return getAttr(await evaluate(node.target, scope), node.name, node.line);
      case "Lambda": {
        const defaults = [];
        for (const param of node.params) defaults.push(param.fallback ? await evaluate(param.fallback, scope) : undefined);
        return { def: { name: "lambda", params: node.params, body: [{ type: "Return", value: node.body, line: node.line }] }, defaults, closure: scope };
      }
      case "ListComp": case "DictComp": {
        const line = node.line || (node.element && node.element.line) || 0;
        const inner = { vars: new Map(), parent: scope };
        const out = node.type === "ListComp" ? [] : new PyDict();
        const walk = async depth => {
          if (depth === node.clauses.length) {
            tick(line);
            if (node.type === "ListComp") out.push(await evaluate(node.element, inner));
            else dictSet(out, await evaluate(node.key, inner), await evaluate(node.value, inner), line);
            return;
          }
          const clause = node.clauses[depth];
          const target = clause.targets.length === 1 ? { type: "Name", name: clause.targets[0] } : { type: "Tuple", items: clause.targets.map(name => ({ type: "Name", name })) };
          for (const item of items(await evaluate(clause.iter, inner), line)) {
            await assign(target, item, inner, line);
            let keep = true;
            for (const condition of clause.conditions) if (!truthy(await evaluate(condition, inner))) { keep = false; break; }
            if (keep) await walk(depth + 1);
          }
        };
        await walk(0);
        return out;
      }
      case "Call": {
        if (node.func.type === "Name" && node.func.name === "super" && !node.args.length) {
          const owner = lookup(scope, "__class__", node.line);
          const self = lookup(scope, "__self__", node.line);
          if (!(owner instanceof PyClass)) throw Error(node.line + "행: super()는 클래스 메서드 안에서만 쓸 수 있어요.");
          return new SuperProxy(owner.base, self);
        }
        const fn = await evaluate(node.func, scope);
        const args = [];
        const kwargs = {};
        for (const arg of node.args) {
          if (arg.type === "Star") args.push(...items(await evaluate(arg.value, scope), node.line));
          else if (arg.type === "DStar") {
            const dict = await evaluate(arg.value, scope);
            if (!(dict instanceof PyDict)) throw typedError("TypeError", node.line, "** 다음에는 딕셔너리가 필요해요.");
            for (const [key, value] of dict.map.values()) kwargs[String(key)] = value;
          } else args.push(await evaluate(arg, scope));
        }
        for (const [key, value] of Object.entries(node.kwargs)) kwargs[key] = await evaluate(value, scope);
        return call(fn, args, kwargs, node.line);
      }
    }
    throw Error("지원하지 않는 식이에요.");
  }

  async function assign(target, value, scope, line) {
    if (target.type === "Name") { setVar(scope, target.name, value); return; }
    if (target.type === "Tuple" || target.type === "List") {
      const values = items(value, line);
      if (values.length !== target.items.length) throw Error(line + "행: 값 " + values.length + "개를 변수 " + target.items.length + "개에 나눠 담을 수 없어요.");
      for (let i = 0; i < values.length; i++) await assign(target.items[i], values[i], scope, line);
      return;
    }
    if (target.type === "Attr") {
      const owner = await evaluate(target.target, scope);
      if (owner instanceof PyInstance || owner instanceof PyClass) { owner.attrs.set(target.name, value); return; }
      throw Error(line + "행: " + formatValue(owner, true) + "에는 속성을 넣을 수 없어요.");
    }
    const container = await evaluate(target.target, scope);
    const key = await evaluate(target.index, scope);
    if (container instanceof PyDict) { dictSet(container, key, value, line); return; }
    if (container instanceof PyTuple) throw Error(line + "행: 튜플은 만든 뒤에 바꿀 수 없어요. 리스트를 써 주세요.");
    if (!Array.isArray(container)) throw Error(line + "행: 리스트나 딕셔너리 칸에만 값을 넣을 수 있어요.");
    container[seqIndex(container, key, line)] = value;
  }

  async function runLoopBody(body, scope) {
    try { await execBlock(body, scope); }
    catch (signal) {
      if (signal instanceof BreakSignal) return false;
      if (signal instanceof ContinueSignal) return true;
      throw signal;
    }
    return true;
  }

  async function execBlock(statements, scope) {
    for (const statement of statements) await exec(statement, scope);
  }

  async function exec(node, scope) {
    tick(node.line);
    switch (node.type) {
      case "Pass": return;
      case "Global":
        if (scope.globalNames) node.names.forEach(name => scope.globalNames.add(name));
        return;
      case "Expr": {
        const expr = node.expr;
        loudScan = expr.type === "Call" && expr.func.type === "Attr" && expr.func.name === "scan";
        try { await evaluate(expr, scope); }
        finally { loudScan = false; }
        return;
      }
      case "Assign": {
        const value = await evaluate(node.value, scope);
        for (const target of node.targets) await assign(target, value, scope, node.line);
        return;
      }
      case "AugAssign": {
        const current = await evaluate(node.target, scope);
        let next = await evaluate(node.value, scope);
        if (node.op === "+" && Array.isArray(current) && !(current instanceof PyTuple)) { current.push(...items(next, node.line)); next = current; }
        else next = binary(node.op, current, next, node.line);
        await assign(node.target, next, scope, node.line);
        return;
      }
      case "If": await execBlock(truthy(await evaluate(node.test, scope)) ? node.body : node.orelse, scope); return;
      case "While":
        while (truthy(await evaluate(node.test, scope))) {
          tick(node.line);
          if (!(await runLoopBody(node.body, scope))) break;
        }
        return;
      case "For": {
        const iterable = items(await evaluate(node.iter, scope), node.line);
        const target = node.targets.length === 1 ? { type: "Name", name: node.targets[0] } : { type: "Tuple", items: node.targets.map(name => ({ type: "Name", name })) };
        for (const item of iterable) {
          tick(node.line);
          await assign(target, item, scope, node.line);
          if (!(await runLoopBody(node.body, scope))) break;
        }
        return;
      }
      case "Try": {
        let failed = false;
        try {
          try { await execBlock(node.body, scope); }
          catch (error) {
            const instance = toPyException(error);
            if (!instance) throw error;
            failed = true;
            let matched = null;
            for (const handler of node.handlers) {
              if (!handler.kind) { matched = handler; break; }
              const kinds = await evaluate(handler.kind, scope);
              const list = kinds instanceof PyTuple ? Array.from(kinds) : [kinds];
              if (list.some(kind => !(kind instanceof PyClass))) throw typedError("TypeError", handler.line, "except 다음에는 예외 클래스가 필요해요.");
              if (list.some(kind => { for (let cls = instance.cls; cls; cls = cls.base) if (cls === kind) return true; return false; })) { matched = handler; break; }
            }
            if (!matched) throw error;
            if (matched.name) setVar(scope, matched.name, instance);
            handling.push(instance);
            try { await execBlock(matched.body, scope); }
            finally { handling.pop(); }
          }
          if (!failed) await execBlock(node.orelse, scope);
        } finally {
          if (node.final.length) await execBlock(node.final, scope);
        }
        return;
      }
      case "Raise": {
        if (!node.value) {
          if (!handling.length) throw typedError("RuntimeError", node.line, "다시 던질 예외가 없어요.");
          throw new RaiseSignal(handling[handling.length - 1], node.line);
        }
        let value = await evaluate(node.value, scope);
        if (value instanceof PyClass) value = await call(value, [], {}, node.line);
        if (!(value instanceof PyInstance) || !isException(value.cls)) throw typedError("TypeError", node.line, "raise 다음에는 예외 클래스나 예외 객체가 필요해요.");
        throw new RaiseSignal(value, node.line);
      }
      case "Assert":
        if (!truthy(await evaluate(node.test, scope))) {
          throw new RaiseSignal(makeException("AssertionError", node.message ? formatValue(await evaluate(node.message, scope)) : undefined), node.line);
        }
        return;
      case "Del":
        for (const target of node.targets) {
          if (target.type === "Name") {
            const owner = scope.globalNames && scope.globalNames.has(target.name) ? globals : scope;
            if (!owner.vars.delete(target.name)) throw typedError("NameError", node.line, "'" + target.name + "'이(가) 정의되지 않았어요.");
          } else if (target.type === "Attr") {
            const owner = await evaluate(target.target, scope);
            if (!((owner instanceof PyInstance || owner instanceof PyClass) && owner.attrs.delete(target.name))) throw typedError("AttributeError", node.line, "'" + target.name + "' 속성이 없어요.");
          } else {
            const container = await evaluate(target.target, scope);
            const key = await evaluate(target.index, scope);
            if (container instanceof PyDict) {
              if (!container.map.delete(dictKey(key, node.line))) throw typedError("KeyError", node.line, "딕셔너리에 " + formatValue(key, true) + " 키가 없어요.");
            } else if (Array.isArray(container) && !(container instanceof PyTuple)) container.splice(seqIndex(container, key, node.line), 1);
            else throw typedError("TypeError", node.line, "리스트나 딕셔너리 칸만 지울 수 있어요.");
          }
        }
        return;
      case "Break": throw new BreakSignal();
      case "Continue": throw new ContinueSignal();
      case "Return": throw new ReturnSignal(node.value ? await evaluate(node.value, scope) : null);
      case "Def": {
        const defaults = [];
        for (const param of node.params) defaults.push(param.fallback ? await evaluate(param.fallback, scope) : undefined);
        setVar(scope, node.name, { def: node, defaults, closure: scope });
        return;
      }
      case "Class": {
        const base = node.base ? await evaluate(node.base, scope) : null;
        if (base !== null && !(base instanceof PyClass)) throw Error(node.line + "행: 부모 클래스 자리에는 클래스가 필요해요.");
        const classScope = { vars: new Map(), parent: scope, isClass: true };
        await execBlock(node.body, classScope);
        const cls = new PyClass(node.name, base, classScope.vars);
        for (const value of classScope.vars.values()) if (value && value.def) value.owner = cls;
        setVar(scope, node.name, cls);
        return;
      }
    }
  }

  try {
    await execBlock(program, globals);
    if (ros && rosState.nodeMade && !rosState.spun && !rosState.published) say(["노드를 만들었지만 rclpy.spin(노드)를 부르지 않아서 콜백과 타이머가 한 번도 돌지 않았어요. 코드 끝에 rclpy.spin(노드)를 넣어 보세요."]);
  }
  catch (signal) {
    if (signal instanceof BreakSignal || signal instanceof ContinueSignal) throw Error("break/continue는 반복문 안에서만 쓸 수 있어요.");
    if (signal instanceof ReturnSignal) return;
    if (signal instanceof RaiseSignal) {
      const message = formatValue(signal.instance);
      throw Error(signal.line + "행: " + signal.instance.cls.name + (message ? ": " + message : ""));
    }
    throw signal;
  }
}

const SENSOR_LABELS = ["왼쪽", "왼쪽 앞", "앞", "오른쪽 앞", "오른쪽"];

function parseSimpleBlock(block, at) {
  const allowed = ["forward", "turn", "setSpeed", "wait", "scan", "log"];
  if (!block || !allowed.includes(block.name)) throw Error(at + " 명령을 확인해 주세요.");
  if (["scan", "log"].includes(block.name)) return { name: block.name, args: block.value === undefined ? [] : [block.value] };
  const value = Number(block.value);
  if (!Number.isFinite(value)) throw Error(at + "의 값을 숫자로 입력해 주세요.");
  return { name: block.name, args: [value] };
}

// Blocks arrive as a flat list; "만약"/"반복" open a group and "끝" closes it.
const ARM_BLOCKS = { armAboveBox: 1, armAboveTarget: 1, armLift: 1, armMoveTo: 3, armJoints: 3, armGrab: 0, armRelease: 0 };

function parseArmBlock(block, at, index) {
  const name = block && block.name;
  if (name === "wait" || name === "log") {
    if (name === "log") return { name, text: String(block.value ?? ""), index };
    const ms = Number(block.value);
    if (!Number.isFinite(ms) || ms < 0) throw Error(at + "의 값을 숫자로 입력해 주세요.");
    return { name, values: [ms], index };
  }
  if (!(name in ARM_BLOCKS)) throw Error(at + "은(는) 로봇팔에서 쓸 수 없는 블록이에요.");
  const values = (Array.isArray(block.values) ? block.values : []).map(Number);
  if (values.length !== ARM_BLOCKS[name] || !values.every(Number.isFinite)) throw Error(at + "의 값을 숫자로 입력해 주세요.");
  return { name, values, index };
}

async function runArmBlock(op, robot) {
  const v = op.values || [];
  const state = () => robot.command("arm_state", []);
  switch (op.name) {
    case "armAboveBox": { const st = await state(); return robot.command("arm_move_to", [st.box[0], st.box[1], st.box[2] + v[0]]); }
    case "armAboveTarget": { const st = await state(); return robot.command("arm_move_to", [st.target[0], st.target[1], 15 + v[0]]); }
    case "armLift": { const st = await state(); return robot.command("arm_move_to", [st.tip[0], st.tip[1], v[0]]); }
    case "armMoveTo": return robot.command("arm_move_to", [v[0], v[1], v[2]]);
    case "armJoints": return robot.command("arm_move", v);
    case "armGrab": return robot.command("arm_grab", []);
    case "armRelease": return robot.command("arm_release", []);
    case "wait": return robot.wait(v[0]);
    case "log": logArgs([op.text]); return null;
  }
  throw Error("지원하지 않는 블록이에요.");
}

async function executeArmOperations(operations, robot) {
  for (const operation of operations) {
    if (!active) throw Error("Execution stopped");
    if (operation.name === "repeat") {
      for (let i = 0; i < operation.count; i++) await executeArmOperations(operation.body, robot);
      continue;
    }
    try { await runArmBlock(operation, robot); }
    catch (error) {
      if (error && error.message === "Execution stopped") throw error;
      throw Error((operation.index + 1) + "번째 블록: " + (error && error.message || error));
    }
  }
}

const LINE_SENSOR_LABELS = ["왼쪽 끝", "왼쪽", "가운데", "오른쪽", "오른쪽 끝"];

function parseLineBlock(block, at, index) {
  const name = block && block.name;
  if (name === "log") return { name, text: String(block.value ?? ""), index };
  if (name === "wait") {
    const ms = Number(block.value);
    if (!Number.isFinite(ms) || ms < 0) throw Error(at + "의 값을 숫자로 입력해 주세요.");
    return { name, values: [ms], index };
  }
  if (name === "lineStop") return { name, values: [], index };
  if (name !== "lineDrive") throw Error(at + "은(는) 라인 트레이서에서 쓸 수 없는 블록이에요.");
  const values = (Array.isArray(block.values) ? block.values : []).map(Number);
  if (values.length !== 3 || !values.every(Number.isFinite)) throw Error(at + "의 값을 숫자로 입력해 주세요.");
  if (values[2] < 0.01 || values[2] > 2) throw Error(at + ": 달리는 시간은 0.01초~2초 사이로 입력해 주세요.");
  return { name, values, index };
}

async function executeLineOperations(operations, robot) {
  for (const operation of operations) {
    if (!active) throw Error("Execution stopped");
    if (operation.name === "if") {
      const value = (await robot.command("line_state", [])).sensors[operation.sensor];
      await executeLineOperations(value >= 0.5 ? operation.then : operation.otherwise || [], robot);
      continue;
    }
    if (operation.name === "repeat") {
      for (let i = 0; i < operation.count; i++) await executeLineOperations(operation.body, robot);
      continue;
    }
    if (operation.name === "untilGoal") {
      for (let i = 0; !(await robot.command("line_state", [])).done; i++) {
        if (i >= 5000) throw Error("5000번 반복해도 한 바퀴를 돌지 못해 멈췄어요.");
        await executeLineOperations(operation.body, robot);
      }
      continue;
    }
    try {
      const v = operation.values || [];
      if (operation.name === "lineDrive") await robot.command("line_drive", v);
      else if (operation.name === "lineStop") await robot.command("line_stop", []);
      else if (operation.name === "wait") await robot.wait(v[0]);
      else if (operation.name === "log") logArgs([operation.text]);
    } catch (error) {
      if (error && error.message === "Execution stopped") throw error;
      throw Error((operation.index + 1) + "번째 블록: " + (error && error.message || error));
    }
  }
}

const MAZE_SIDE_LABELS = ["왼쪽", "앞", "오른쪽"];

function parseMazeBlock(block, at, index) {
  const name = block && block.name;
  if (name === "log") return { name, text: String(block.value ?? ""), index };
  if (name === "wait") {
    const ms = Number(block.value);
    if (!Number.isFinite(ms) || ms < 0) throw Error(at + "의 값을 숫자로 입력해 주세요.");
    return { name, values: [ms], index };
  }
  if (name === "mazeLeft" || name === "mazeRight") return { name, values: [], index };
  if (name !== "mazeForward") throw Error(at + "은(는) 미로 탐색에서 쓸 수 없는 블록이에요.");
  const cells = Number(block.value);
  if (!Number.isInteger(cells) || cells < 1 || cells > 20) throw Error(at + ": 칸 수는 1~20 사이 정수로 입력해 주세요.");
  return { name, values: [cells], index };
}

async function executeMazeOperations(operations, robot) {
  for (const operation of operations) {
    if (!active) throw Error("Execution stopped");
    if (operation.name === "if") {
      const open = !(await robot.command("maze_state", [])).walls[operation.side];
      await executeMazeOperations(open ? operation.then : operation.otherwise || [], robot);
      continue;
    }
    if (operation.name === "repeat") {
      for (let i = 0; i < operation.count; i++) await executeMazeOperations(operation.body, robot);
      continue;
    }
    if (operation.name === "untilGoal") {
      for (let i = 0; !(await robot.command("maze_state", [])).done; i++) {
        if (i >= 5000) throw Error("5000번 반복해도 출구에 도착하지 못해 멈췄어요.");
        await executeMazeOperations(operation.body, robot);
      }
      continue;
    }
    try {
      const v = operation.values || [];
      if (operation.name === "mazeForward") await robot.command("maze_forward", v);
      else if (operation.name === "mazeLeft") await robot.command("maze_turn", ["left"]);
      else if (operation.name === "mazeRight") await robot.command("maze_turn", ["right"]);
      else if (operation.name === "wait") await robot.wait(v[0]);
      else if (operation.name === "log") logArgs([operation.text]);
    } catch (error) {
      if (error && error.message === "Execution stopped") throw error;
      throw Error((operation.index + 1) + "번째 블록: " + (error && error.message || error));
    }
  }
}

function parseDrawBlock(block, at, index) {
  const name = block && block.name;
  const value = Number(block && block.value);
  const need = (ok, message) => { if (!ok) throw Error(at + ": " + message); };
  if (name === "log") return { name, text: String(block.value ?? ""), index };
  if (name === "wait") { need(Number.isFinite(value) && value >= 0, "값을 숫자로 입력해 주세요."); return { name, values: [value], index }; }
  if (name === "drawPenUp" || name === "drawPenDown") return { name, values: [], index };
  if (name === "drawColor") { need(typeof block.value === "string" && block.value, "펜 색을 골라 주세요."); return { name, values: [block.value], index }; }
  if (name === "drawGoto") {
    const values = (Array.isArray(block.values) ? block.values : []).map(Number);
    need(values.length === 2 && values.every(Number.isFinite), "x, y를 숫자로 입력해 주세요.");
    return { name, values, index };
  }
  const ranges = { drawForward: [-2000, 2000, "거리"], drawLeft: [-3600, 3600, "각도"], drawRight: [-3600, 3600, "각도"], drawCircle: [-1000, 1000, "반지름"], drawWidth: [1, 40, "굵기"], drawSpeed: [0, 10, "속도"] };
  if (!ranges[name]) throw Error(at + "은(는) 그림 그리기에서 쓸 수 없는 블록이에요.");
  const [min, max, what] = ranges[name];
  need(Number.isFinite(value) && value >= min && value <= max, what + "는 " + min + "~" + max + " 사이 숫자로 입력해 주세요.");
  if (name === "drawCircle") need(Math.abs(value) >= 1, "반지름은 1px 이상이어야 해요.");
  return { name, values: [value], index };
}

async function executeDrawOperations(operations, robot) {
  for (const operation of operations) {
    if (!active) throw Error("Execution stopped");
    if (operation.name === "repeat") {
      for (let i = 0; i < operation.count; i++) await executeDrawOperations(operation.body, robot);
      continue;
    }
    try {
      const v = operation.values || [];
      const commands = {
        drawForward: ["draw_move", [v[0]]],
        drawLeft: ["draw_turn", [-v[0]]],
        drawRight: ["draw_turn", [v[0]]],
        drawCircle: ["draw_circle", [v[0], 360]],
        drawGoto: ["draw_goto", v],
        drawPenUp: ["draw_pen", [false]],
        drawPenDown: ["draw_pen", [true]],
        drawColor: ["draw_pen", [null, v[0]]],
        drawWidth: ["draw_pen", [null, null, v[0]]],
        drawSpeed: ["draw_speed", [v[0]]]
      };
      if (commands[operation.name]) await robot.command(...commands[operation.name]);
      else if (operation.name === "wait") await robot.wait(v[0]);
      else if (operation.name === "log") logArgs([operation.text]);
    } catch (error) {
      if (error && error.message === "Execution stopped") throw error;
      throw Error((operation.index + 1) + "번째 블록: " + (error && error.message || error));
    }
  }
}

function parseBlocks(blocks, lab) {
  if (!Array.isArray(blocks) || blocks.length === 0) throw Error("블록을 하나 이상 추가해 주세요.");
  const root = [];
  const stack = [{ node: null, list: root }];
  blocks.forEach((block, index) => {
    const at = (index + 1) + "번째 블록";
    const top = stack[stack.length - 1];
    const name = block && block.name;
    if (lab === "arm" && (name === "ifNear" || name === "untilGoal" || name === "else")) throw Error(at + "은(는) 로봇팔에서 쓸 수 없는 블록이에요.");
    if (lab === "line" && (name === "ifNear" || name === "untilGoal")) throw Error(at + "은(는) 라인 트레이서에서 쓸 수 없는 블록이에요.");
    if (lab === "draw" && ["ifNear", "lineIf", "untilLap", "mazeIf", "untilGoal"].includes(name)) throw Error(at + "은(는) 그림 그리기에서 쓸 수 없는 블록이에요.");
    if (lab !== "draw" && typeof name === "string" && name.startsWith("draw")) throw Error(at + "은(는) 그림 그리기에서만 쓸 수 있어요.");
    if (lab === "maze" && ["ifNear", "lineIf", "untilLap"].includes(name)) throw Error(at + "은(는) 미로 탐색에서 쓸 수 없는 블록이에요.");
    if (lab !== "maze" && name === "mazeIf") throw Error(at + "은(는) 미로 탐색에서만 쓸 수 있어요.");
    if (lab !== "line" && (name === "lineIf" || name === "untilLap")) throw Error(at + "은(는) 라인 트레이서에서만 쓸 수 있어요.");
    if (name === "mazeIf") {
      const side = Number(block.side);
      if (![0, 1, 2].includes(side)) throw Error(at + ": 방향을 골라 주세요.");
      const node = { name: "if", side, then: [], otherwise: null, index };
      top.list.push(node);
      stack.push({ node, list: node.then });
    } else if (name === "lineIf") {
      const sensor = Number(block.sensor);
      if (![0, 1, 2, 3, 4].includes(sensor)) throw Error(at + ": 센서를 골라 주세요.");
      const node = { name: "if", sensor, then: [], otherwise: null, index };
      top.list.push(node);
      stack.push({ node, list: node.then });
    } else if (name === "untilLap") {
      const node = { name: "untilGoal", body: [], index };
      top.list.push(node);
      stack.push({ node, list: node.body });
    } else if (name === "ifNear") {
      const sensor = Number(block.sensor);
      const limit = Number(block.value);
      if (![0, 1, 2, 3, 4].includes(sensor)) throw Error(at + ": 센서 방향을 골라 주세요.");
      if (!Number.isFinite(limit) || limit < 1 || limit > 250) throw Error(at + ": 거리는 1~250px 사이로 입력해 주세요.");
      const node = { name: "if", sensor, limit, then: [], otherwise: null, index };
      top.list.push(node);
      stack.push({ node, list: node.then });
    } else if (name === "repeat") {
      const count = Number(block.value);
      if (!Number.isInteger(count) || count < 1 || count > 100) throw Error(at + ": 반복 횟수는 1~100 사이 정수로 입력해 주세요.");
      const node = { name: "repeat", count, body: [], index };
      top.list.push(node);
      stack.push({ node, list: node.body });
    } else if (name === "untilGoal") {
      const node = { name: "untilGoal", body: [], index };
      top.list.push(node);
      stack.push({ node, list: node.body });
    } else if (name === "else") {
      if (!top.node || top.node.name !== "if" || top.node.otherwise) throw Error(at + ": '아니면' 블록은 '만약'과 '끝' 사이에 한 번만 놓을 수 있어요.");
      top.node.otherwise = [];
      top.list = top.node.otherwise;
    } else if (name === "end") {
      if (!top.node) throw Error(at + ": 짝이 되는 '만약'이나 '반복' 블록이 없는 '끝' 블록이에요.");
      stack.pop();
    } else {
      top.list.push(lab === "arm" ? parseArmBlock(block, at, index) : lab === "line" ? parseLineBlock(block, at, index) : lab === "maze" ? parseMazeBlock(block, at, index) : lab === "draw" ? parseDrawBlock(block, at, index) : parseSimpleBlock(block, at));
    }
  });
  if (stack.length > 1) throw Error((stack[stack.length - 1].node.index + 1) + "번째 블록을 닫는 '끝' 블록이 필요해요.");
  return root;
}

const GOAL_LOOP_LIMIT = 200;

async function executeOperations(operations, robot) {
  for (const operation of operations) {
    if (!active) throw Error("Execution stopped");
    if (operation.name === "if") {
      const distance = (await robot.sense())[operation.sensor];
      const near = distance < operation.limit;
      logArgs([SENSOR_LABELS[operation.sensor] + " 거리 " + distance + "px → " + (near ? "만약 실행" : operation.otherwise ? "아니면 실행" : "건너뜀")]);
      await executeOperations(near ? operation.then : operation.otherwise || [], robot);
      continue;
    }
    if (operation.name === "repeat") {
      for (let i = 0; i < operation.count; i++) await executeOperations(operation.body, robot);
      continue;
    }
    if (operation.name === "untilGoal") {
      for (let i = 0; !(await robot.atGoal()); i++) {
        if (i >= GOAL_LOOP_LIMIT) throw Error(GOAL_LOOP_LIMIT + "번 반복해도 목표에 닿지 못해 멈췄어요.");
        await executeOperations(operation.body, robot);
      }
      continue;
    }
    const args = operation.args;
    switch (operation.name) {
      case "forward": await robot.forward(args[0]); break;
      case "turn": await robot.turn(args[0]); break;
      case "setSpeed": await robot.setSpeed(args[0]); break;
      case "wait": await robot.wait(args[0]); break;
      case "scan": logArgs(["거리 센서", await robot.scan()]); break;
      case "log": logArgs(args); break;
      default: throw Error("지원하지 않는 로봇 명령입니다.");
    }
  }
}

onmessage = event => {
  const message = event.data || {};
  if (message.type === "result") {
    const waiter = waiters.get(message.id);
    if (!waiter) return;
    waiters.delete(message.id);
    message.error ? waiter.reject(Error(message.error)) : waiter.resolve(message.result);
    return;
  }
  if (message.type !== "run") return;
  active = true;
  const robot = {
    forward: px => ask("forward", [px]),
    turn: deg => ask("turn", [deg]),
    scan: () => ask("scan", []),
    sense: () => ask("scan", [true]),
    atGoal: () => ask("goal", []),
    pose: () => ask("pose", []),
    drive: (v, w, seconds) => ask("drive", [v, w, seconds]),
    command: (name, args) => ask(name, args),
    setSpeed: speed => ask("speed", [speed]),
    wait: milliseconds => {
      const value = Math.max(0, Number(milliseconds) || 0);
      if (value > 30000) return Promise.reject(Error("wait는 30000ms 이하로 설정해 주세요."));
      return new Promise(resolve => setTimeout(resolve, value));
    },
    log: (...args) => logArgs(args)
  };
  try {
    const execution = message.language === "blocks"
      ? (message.lab === "arm" ? executeArmOperations(parseBlocks(message.blocks, "arm"), robot)
        : message.lab === "line" ? executeLineOperations(parseBlocks(message.blocks, "line"), robot)
        : message.lab === "maze" ? executeMazeOperations(parseBlocks(message.blocks, "maze"), robot)
        : message.lab === "draw" ? executeDrawOperations(parseBlocks(message.blocks, "draw"), robot)
        : executeOperations(parseBlocks(message.blocks), robot))
      : runProgram(String(message.code || ""), robot, message.language, message.lab);
    Promise.resolve(execution).then(() => {
      active = false;
      postMessage({ type: "done" });
    }).catch(error => {
      active = false;
      postMessage({ type: "error", message: error && error.message || String(error) });
    });
  } catch (error) {
    active = false;
    postMessage({ type: "error", message: error && error.message || String(error) });
  }
};
