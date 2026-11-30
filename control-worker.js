let waiters = new Map();
let next = 1;
let active = false;
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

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

function literal(source, lineNumber) {
  const value = source.trim();
  if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(value)) return Number(value);
  if (/^(true|false)$/.test(value)) return value === "true";
  if (/^"(?:[^"\\]|\\.)*"$/.test(value)) {
    try { return JSON.parse(value); } catch (_) {}
  }
  if (/^'(?:[^'\\]|\\.)*'$/.test(value)) return value.slice(1, -1).replace(/\\'/g, "'").replace(/\\\\/g, "\\");
  throw Error("" + lineNumber + "행: 숫자나 따옴표로 감싼 문자열만 명령 인자로 사용할 수 있습니다.");
}

function parseRobotCode(language, source) {
  const lines = source.split(/\r?\n/);
  const operations = [];
  let inBlockComment = false;
  lines.forEach((raw, index) => {
    let line = raw.trim();
    const lineNumber = index + 1;
    if (inBlockComment) {
      const end = line.indexOf("*/");
      if (end < 0) return;
      line = line.slice(end + 2).trim();
      inBlockComment = false;
    }
    if (language === "java") {
      if (line.startsWith("/*")) {
        const end = line.indexOf("*/", 2);
        if (end < 0) { inBlockComment = true; return; }
        line = line.slice(end + 2).trim();
      }
      line = line.replace(/\/\/.*$/, "").trim();
    } else {
      line = line.replace(/#.*$/, "").trim();
    }
    if (!line) return;
    if (language === "java" && /^(package\s+[^;]+;|import\s+[^;]+;|public\s+class\s+\w+\s*\{|class\s+\w+\s*\{|public\s+static\s+void\s+main\s*\([^)]*\)\s*\{|\{\s*|}\s*;?)$/.test(line)) return;

    const printMatch = language === "java"
      ? line.match(/^System\.out\.println\s*\((.*)\)\s*;?$/)
      : line.match(/^print\s*\((.*)\)\s*;?$/);
    if (printMatch) {
      operations.push({ name: "log", args: [literal(printMatch[1], lineNumber)] });
      return;
    }

    const call = line.match(/^(?:await\s+)?(?:robot|node\.robot)\.(forward|turn|setSpeed|set_speed|wait|scan|log)\s*\((.*)\)\s*;?$/);
    if (!call) {
      throw Error(language === "ros2"
        ? lineNumber + "행: ROS 2 교육용 모드에서는 await robot.forward(px), await robot.turn(deg) 형식의 로봇 API 호출을 지원합니다."
        : lineNumber + "행: 로봇 API 호출만 실행할 수 있습니다. 변수·반복문·함수는 아직 지원하지 않습니다.");
    }
    const method = call[1] === "set_speed" ? "setSpeed" : call[1];
    const rawArg = call[2].trim();
    if (method === "scan") {
      if (rawArg) throw Error(lineNumber + "행: scan()은 인자를 받지 않습니다.");
      operations.push({ name: "scan", args: [] });
    } else if (method === "log") {
      operations.push({ name: "log", args: rawArg ? [literal(rawArg, lineNumber)] : [] });
    } else {
      if (!rawArg) throw Error(lineNumber + "행: " + method + " 명령에는 숫자 인자가 필요합니다.");
      operations.push({ name: method, args: [literal(rawArg, lineNumber)] });
    }
  });
  if (!operations.length) throw Error("실행할 로봇 명령이 없습니다.");
  return operations;
}

function parseBlocks(blocks) {
  if (!Array.isArray(blocks) || blocks.length === 0) throw Error("블록을 하나 이상 추가해 주세요.");
  return blocks.map((block, index) => {
    const allowed = ["forward", "turn", "setSpeed", "wait", "scan", "log"];
    if (!block || !allowed.includes(block.name)) throw Error((index + 1) + "번째 블록 명령을 확인해 주세요.");
    if (["scan", "log"].includes(block.name)) return { name: block.name, args: block.value === undefined ? [] : [block.value] };
    const value = Number(block.value);
    if (!Number.isFinite(value)) throw Error((index + 1) + "번째 블록의 값을 숫자로 입력해 주세요.");
    return { name: block.name, args: [value] };
  });
}

async function executeOperations(operations, robot) {
  for (const operation of operations) {
    if (!active) throw Error("Execution stopped");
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
    setSpeed: speed => ask("speed", [speed]),
    wait: milliseconds => {
      const value = Math.max(0, Number(milliseconds) || 0);
      if (value > 30000) return Promise.reject(Error("wait는 30000ms 이하로 설정해 주세요."));
      return new Promise(resolve => setTimeout(resolve, value));
    },
    log: (...args) => logArgs(args)
  };
  try {
    let execution;
    if (message.language === "javascript") {
      const safeConsole = { log: (...args) => logArgs(args), info: (...args) => logArgs(args), warn: (...args) => logArgs(args), error: (...args) => logArgs(args) };
      execution = new AsyncFunction("robot", "console", message.code)(robot, safeConsole);
    } else {
      const operations = message.language === "blocks" ? parseBlocks(message.blocks) : parseRobotCode(message.language, message.code);
      execution = executeOperations(operations, robot);
    }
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
