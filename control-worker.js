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
// Supports variables, if/elif/else, while, for-in, break/continue, def/return,
// lists, f-strings and common built-ins. "await" is accepted and ignored.

const KEYWORDS = new Set(["if", "elif", "else", "while", "for", "in", "not", "and", "or", "break", "continue", "pass", "def", "async", "await", "return", "True", "False", "None", "import", "from", "as", "global", "nonlocal", "is"]);
const STEP_LIMIT = 200000;
const CALL_DEPTH_LIMIT = 100;

class BreakSignal {}
class ContinueSignal {}
class ReturnSignal { constructor(value) { this.value = value; } }

function unescapeString(raw) {
  return raw.replace(/\\(.)/g, (_, ch) => ({ n: "\n", t: "\t", "\\": "\\", "'": "'", '"': '"' })[ch] ?? "\\" + ch);
}

function tokenize(source) {
  const tokens = [];
  const lines = source.replace(/\t/g, "    ").split(/\r?\n/);
  const indents = [0];
  let depth = 0;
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
      if ("([{".includes(op[0])) depth++;
      if (")]}".includes(op[0])) depth = Math.max(0, depth - 1);
      push("OP", op[0], line);
      i += op[0].length;
    }
    if (depth === 0) endStatement(line);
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
        const target = take();
        if (target.type !== "NAME") fail("for 다음에는 변수 이름이 필요해요.", target);
        if (!isKw("in")) fail("for 문에는 'in'이 필요해요.");
        take();
        const iter = expression();
        expectOp(":");
        return [{ type: "For", name: target.value, iter, body: block(), line: token.line }];
      }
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

  function functionDef() {
    const token = take();
    const name = take();
    if (name.type !== "NAME") fail("def 다음에는 함수 이름이 필요해요.", name);
    expectOp("(");
    const params = [];
    while (!isOp(")")) {
      const param = take();
      if (param.type !== "NAME") fail("매개변수 이름이 필요해요.", param);
      if (isOp(":")) { take(); expression(); }
      let fallback = null;
      if (isOp("=")) { take(); fallback = expression(); }
      params.push({ name: param.value, fallback });
      if (!isOp(")")) expectOp(",");
    }
    take();
    if (isOp("->")) { take(); expression(); }
    expectOp(":");
    return { type: "Def", name: name.value, params, body: block(), line: token.line };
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
      if (token.value === "return") { take(); return { type: "Return", value: endOfLine() ? null : expression(), line: token.line }; }
      if (["import", "from", "global", "nonlocal"].includes(token.value)) {
        while (!endOfLine()) take();
        return { type: "Pass", line: token.line };
      }
    }
    const target = expression();
    if (isOp(":") && target.type === "Name") { take(); expression(); if (!isOp("=")) return { type: "Pass", line: token.line }; }
    if (isOp("=")) {
      take();
      assertTarget(target);
      return { type: "Assign", target, value: expression(), line: token.line };
    }
    if (is("OP") && ["+=", "-=", "*=", "/=", "//=", "%=", "**="].includes(peek().value)) {
      const op = take().value.slice(0, -1);
      assertTarget(target);
      return { type: "AugAssign", target, op, value: expression(), line: token.line };
    }
    return { type: "Expr", expr: target, line: token.line };
  }

  function assertTarget(node) {
    if (node.type !== "Name" && node.type !== "Index") fail("값을 넣을 수 있는 자리는 변수나 리스트 칸뿐이에요.");
  }

  function expression() {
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
          } else args.push(expression());
          if (!isOp(")")) expectOp(",");
        }
        take();
        node = { type: "Call", func: node, args, kwargs, line: open.line };
      } else if (isOp("[")) {
        const open = take();
        const index = expression();
        expectOp("]");
        node = { type: "Index", target: node, index, line: open.line };
      } else if (isOp(".")) {
        const dot = take();
        const name = take();
        if (name.type !== "NAME") fail("'.' 다음에는 이름이 필요해요.", name);
        node = { type: "Attr", target: node, name: name.value, line: dot.line };
      } else return node;
    }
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
      const inner = expression();
      if (isOp(",")) {
        const items = [inner];
        while (isOp(",")) { take(); if (isOp(")")) break; items.push(expression()); }
        expectOp(")");
        return { type: "List", items };
      }
      expectOp(")");
      return inner;
    }
    if (token.type === "OP" && token.value === "[") {
      const items = [];
      while (!isOp("]")) { items.push(expression()); if (!isOp("]")) expectOp(","); }
      take();
      return { type: "List", items };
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
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : String(Math.round(value * 1e6) / 1e6);
  if (typeof value === "string") return nested ? "'" + value + "'" : value;
  if (Array.isArray(value)) return "[" + value.map(item => formatValue(item, true)).join(", ") + "]";
  if (typeof value === "function" || (value && value.def)) return "<function>";
  return "<object>";
}

function truthy(value) {
  return Array.isArray(value) ? value.length > 0 : Boolean(value);
}

function sameValue(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, i) => sameValue(item, b[i]));
  return a === b;
}

async function runProgram(source, robot) {
  const program = parseProgram(source);
  if (!program.length) throw Error("실행할 코드가 없어요.");
  let steps = 0;
  let callDepth = 0;
  let loudScan = false;

  const tick = line => {
    if (!active) throw Error("Execution stopped");
    if (++steps > STEP_LIMIT) throw Error(line + "행: 실행 단계가 너무 많아 멈췄어요. 끝나지 않는 반복이 있는지 확인해 주세요.");
  };
  const say = args => postMessage({ type: "log", message: args.map(value => formatValue(value)).join(" ") });
  const number = (value, line, what) => {
    if (typeof value !== "number" || !Number.isFinite(value)) throw Error(line + "행: " + what + "에는 숫자가 필요해요.");
    return value;
  };
  const nums = (args, line, name) => args.map(value => number(value, line, name + "()"));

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
  const sleep = async (args, line) => { await robot.wait(number(args[0], line, "sleep()") * 1000); return null; };

  const builtins = new Map(Object.entries({
    robot: robotApi,
    node: { robot: robotApi },
    __name__: "__main__",
    print: async args => { say(args); return null; },
    len: async (args, line) => {
      if (typeof args[0] !== "string" && !Array.isArray(args[0])) throw Error(line + "행: len()에는 리스트나 문자열이 필요해요.");
      return args[0].length;
    },
    abs: async (args, line) => Math.abs(number(args[0], line, "abs()")),
    min: async (args, line) => Math.min(...nums(Array.isArray(args[0]) && args.length === 1 ? args[0] : args, line, "min")),
    max: async (args, line) => Math.max(...nums(Array.isArray(args[0]) && args.length === 1 ? args[0] : args, line, "max")),
    sum: async (args, line) => nums(args[0] || [], line, "sum").reduce((a, b) => a + b, 0),
    round: async (args, line) => {
      const digits = args[1] === undefined ? 0 : number(args[1], line, "round()");
      const factor = 10 ** digits;
      return Math.round(number(args[0], line, "round()") * factor) / factor;
    },
    int: async (args, line) => {
      const value = typeof args[0] === "string" ? Number(args[0]) : args[0];
      return Math.trunc(number(value, line, "int()"));
    },
    float: async (args, line) => number(typeof args[0] === "string" ? Number(args[0]) : args[0], line, "float()"),
    str: async args => formatValue(args[0]),
    bool: async args => truthy(args[0]),
    list: async args => (Array.isArray(args[0]) ? args[0].slice() : typeof args[0] === "string" ? [...args[0]] : []),
    range: async (args, line) => {
      const [a, b, c] = nums(args, line, "range");
      const start = args.length > 1 ? a : 0;
      const stop = args.length > 1 ? b : a;
      const step = args.length > 2 ? c : 1;
      if (!step) throw Error(line + "행: range()의 간격은 0이 될 수 없어요.");
      const items = [];
      for (let i = start; step > 0 ? i < stop : i > stop; i += step) {
        items.push(i);
        if (items.length > 100000) throw Error(line + "행: range()가 너무 커요.");
      }
      return items;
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
    rclpy: { init: async () => null, shutdown: async () => null }
  }));

  const globals = { vars: new Map(), parent: null };
  const lookup = (scope, name, line) => {
    for (let current = scope; current; current = current.parent) if (current.vars.has(name)) return current.vars.get(name);
    if (builtins.has(name)) return builtins.get(name);
    throw Error(line + "행: '" + name + "'이(가) 정의되지 않았어요.");
  };

  function binary(op, a, b, line) {
    if (op === "+") {
      if (typeof a === "number" && typeof b === "number") return a + b;
      if (typeof a === "string" && typeof b === "string") return a + b;
      if (Array.isArray(a) && Array.isArray(b)) return a.concat(b);
      throw Error(line + "행: " + formatValue(a, true) + "와(과) " + formatValue(b, true) + "는 더할 수 없어요. 문자열과 숫자를 합치려면 str()을 써 주세요.");
    }
    if (op === "*" && (typeof a === "string" || Array.isArray(a)) && Number.isInteger(b)) {
      return typeof a === "string" ? a.repeat(Math.max(0, b)) : Array.from({ length: Math.max(0, b) }, () => a).flat();
    }
    number(a, line, "'" + op + "' 연산");
    number(b, line, "'" + op + "' 연산");
    if ((op === "/" || op === "//" || op === "%") && b === 0) throw Error(line + "행: 0으로 나눌 수 없어요.");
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
        if (!Array.isArray(b) && typeof b !== "string") throw Error(line + "행: 'in' 오른쪽에는 리스트나 문자열이 필요해요.");
        const found = Array.isArray(b) ? b.some(item => sameValue(item, a)) : b.includes(a);
        return op === "in" ? found : !found;
      }
    }
    if (!((typeof a === "number" && typeof b === "number") || (typeof a === "string" && typeof b === "string"))) {
      throw Error(line + "행: " + formatValue(a, true) + "와(과) " + formatValue(b, true) + "는 크기를 비교할 수 없어요.");
    }
    return op === "<" ? a < b : op === ">" ? a > b : op === "<=" ? a <= b : a >= b;
  }

  function listIndex(list, index, line) {
    if (!Number.isInteger(index)) throw Error(line + "행: 리스트 번호는 정수여야 해요.");
    const at = index < 0 ? list.length + index : index;
    if (at < 0 || at >= list.length) throw Error(line + "행: " + index + "번 칸은 없어요. (길이 " + list.length + ")");
    return at;
  }

  async function call(fn, args, kwargs, line) {
    if (typeof fn === "function") return fn(args, line, kwargs);
    if (fn && fn.def) {
      if (++callDepth > CALL_DEPTH_LIMIT) throw Error(line + "행: 함수 호출이 너무 깊어요.");
      const scope = { vars: new Map(), parent: globals };
      fn.def.params.forEach((param, i) => {
        if (i < args.length) scope.vars.set(param.name, args[i]);
        else if (Object.prototype.hasOwnProperty.call(kwargs, param.name)) scope.vars.set(param.name, kwargs[param.name]);
        else if (fn.defaults[i] !== undefined) scope.vars.set(param.name, fn.defaults[i]);
        else throw Error(line + "행: " + fn.def.name + "()에 '" + param.name + "' 값이 필요해요.");
      });
      try { await execBlock(fn.def.body, scope); return null; }
      catch (signal) {
        if (signal instanceof ReturnSignal) return signal.value;
        if (signal instanceof BreakSignal || signal instanceof ContinueSignal) throw Error(line + "행: break/continue는 반복문 안에서만 쓸 수 있어요.");
        throw signal;
      } finally { callDepth--; }
    }
    throw Error(line + "행: 호출할 수 없는 값이에요.");
  }

  async function evaluate(node, scope) {
    switch (node.type) {
      case "Const": return node.value;
      case "Name": return lookup(scope, node.name, node.line);
      case "List": {
        const items = [];
        for (const item of node.items) items.push(await evaluate(item, scope));
        return items;
      }
      case "Concat": {
        let text = "";
        for (const part of node.parts) text += formatValue(await evaluate(part, scope));
        return text;
      }
      case "Format": {
        const value = await evaluate(node.expr, scope);
        const fixed = node.spec.match(/\.(\d+)f$/);
        if (fixed && typeof value === "number") return value.toFixed(Number(fixed[1]));
        if (/d$/.test(node.spec) && typeof value === "number") return String(Math.trunc(value));
        return formatValue(value);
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
        if (Array.isArray(target)) return target[listIndex(target, index, node.line)];
        if (typeof target === "string") return target[listIndex(target, index, node.line)];
        throw Error(node.line + "행: 리스트나 문자열에만 [번호]를 쓸 수 있어요.");
      }
      case "Attr": {
        const target = await evaluate(node.target, scope);
        if (Array.isArray(target)) {
          if (node.name === "append") return async args => { target.push(args[0]); return null; };
          if (node.name === "pop") return async (args, line) => target.splice(listIndex(target, args.length ? args[0] : -1, line), 1)[0];
        }
        if (target && typeof target === "object" && !Array.isArray(target) && Object.prototype.hasOwnProperty.call(target, node.name)) return target[node.name];
        throw Error(node.line + "행: " + formatValue(target, true) + "에는 '" + node.name + "'이(가) 없어요.");
      }
      case "Call": {
        const fn = await evaluate(node.func, scope);
        const args = [];
        for (const arg of node.args) args.push(await evaluate(arg, scope));
        const kwargs = {};
        for (const [key, value] of Object.entries(node.kwargs)) kwargs[key] = await evaluate(value, scope);
        return call(fn, args, kwargs, node.line);
      }
    }
    throw Error("지원하지 않는 식이에요.");
  }

  async function assign(target, value, scope, line) {
    if (target.type === "Name") { scope.vars.set(target.name, value); return; }
    const list = await evaluate(target.target, scope);
    if (!Array.isArray(list)) throw Error(line + "행: 리스트 칸에만 값을 넣을 수 있어요.");
    list[listIndex(list, await evaluate(target.index, scope), line)] = value;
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
      case "Expr": {
        const call = node.expr;
        loudScan = call.type === "Call" && call.func.type === "Attr" && call.func.name === "scan";
        try { await evaluate(node.expr, scope); }
        finally { loudScan = false; }
        return;
      }
      case "Assign": await assign(node.target, await evaluate(node.value, scope), scope, node.line); return;
      case "AugAssign": {
        const current = await evaluate(node.target, scope);
        await assign(node.target, binary(node.op, current, await evaluate(node.value, scope), node.line), scope, node.line);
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
        const iterable = await evaluate(node.iter, scope);
        if (!Array.isArray(iterable) && typeof iterable !== "string") throw Error(node.line + "행: for 문에는 리스트, 문자열, range()가 필요해요.");
        for (const item of Array.from(iterable)) {
          tick(node.line);
          scope.vars.set(node.name, item);
          if (!(await runLoopBody(node.body, scope))) break;
        }
        return;
      }
      case "Break": throw new BreakSignal();
      case "Continue": throw new ContinueSignal();
      case "Return": throw new ReturnSignal(node.value ? await evaluate(node.value, scope) : null);
      case "Def": {
        const defaults = [];
        for (const param of node.params) defaults.push(param.fallback ? await evaluate(param.fallback, scope) : undefined);
        scope.vars.set(node.name, { def: node, defaults });
        return;
      }
    }
  }

  try { await execBlock(program, globals); }
  catch (signal) {
    if (signal instanceof BreakSignal || signal instanceof ContinueSignal) throw Error("break/continue는 반복문 안에서만 쓸 수 있어요.");
    if (signal instanceof ReturnSignal) return;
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
function parseBlocks(blocks) {
  if (!Array.isArray(blocks) || blocks.length === 0) throw Error("블록을 하나 이상 추가해 주세요.");
  const root = [];
  const stack = [{ node: null, list: root }];
  blocks.forEach((block, index) => {
    const at = (index + 1) + "번째 블록";
    const top = stack[stack.length - 1];
    const name = block && block.name;
    if (name === "ifNear") {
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
      top.list.push(parseSimpleBlock(block, at));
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
      ? executeOperations(parseBlocks(message.blocks), robot)
      : runProgram(String(message.code || ""), robot);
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
