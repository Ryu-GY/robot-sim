// RoboScript maze lab: a robot moves cell by cell through a random maze using three distance sensors
// (left, front, right). Screen coordinates: (0, 0) top-left, x right, y down. Headings are 0 (right),
// 90 (down), 180 (left), 270 (up), clockwise like the other labs.
const MazeCore = (() => {
  const COLS = 16, ROWS = 9, CELL = 50, X0 = 50, Y0 = 50;
  const FORWARD_SECONDS = 0.15, TURN_SECONDS = 0.1, BUMP_SECONDS = 0.2;
  const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  const GOAL = [COLS - 1, ROWS - 1];

  // Perfect maze (one path between any two cells) by depth-first carving, so every wall touches the
  // outer wall and a wall follower always gets out.
  function makeMaze(random = Math.random) {
    const open = Array.from({ length: ROWS }, () => Array.from({ length: COLS }, () => [false, false, false, false]));
    const seen = Array.from({ length: ROWS }, () => Array(COLS).fill(false));
    const stack = [[0, 0]];
    seen[0][0] = true;
    while (stack.length) {
      const [c, r] = stack[stack.length - 1];
      const options = [0, 1, 2, 3].filter(d => {
        const nc = c + DIRS[d][0], nr = r + DIRS[d][1];
        return nc >= 0 && nr >= 0 && nc < COLS && nr < ROWS && !seen[nr][nc];
      });
      if (!options.length) { stack.pop(); continue; }
      const d = options[Math.floor(random() * options.length)];
      const nc = c + DIRS[d][0], nr = r + DIRS[d][1];
      open[r][c][d] = true;
      open[nr][nc][(d + 2) % 4] = true;
      seen[nr][nc] = true;
      stack.push([nc, nr]);
    }
    return open;
  }

  const isOpen = (maze, c, r, d) => maze[r][c][d];
  // px from the cell center to the first wall in direction d
  function distance(maze, c, r, d) {
    let cells = 0;
    while (isOpen(maze, c, r, d)) { c += DIRS[d][0]; r += DIRS[d][1]; cells++; }
    return cells * CELL + CELL / 2;
  }
  const center = (c, r) => ({ x: X0 + c * CELL + CELL / 2, y: Y0 + r * CELL + CELL / 2 });

  // Robot state and timed actions; `advance(seconds)` plays the current action and returns it when done.
  function createRun(maze) {
    const run = { maze, c: 0, r: 0, d: 0, time: 0, moves: 0, bumps: 0, turns: 0, visited: new Set(["0,0"]), action: null, done: false };
    return run;
  }
  function sensors(run) {
    return [3, 0, 1].map(turn => distance(run.maze, run.c, run.r, (run.d + turn) % 4));
  }
  function state(run) {
    const dist = sensors(run);
    return {
      cell: [run.c, run.r],
      heading: run.d * 90,
      distances: dist,
      walls: dist.map(v => v < CELL),
      goal: GOAL.slice(),
      done: run.done,
      moves: run.moves,
      bumps: run.bumps,
      visited: run.visited.size
    };
  }
  // Starts an action: "forward" (one cell) or "left"/"right" (90 degrees). Returns the action object.
  function start(run, kind) {
    if (run.action) throw new Error("이미 움직이는 중이에요.");
    if (kind === "forward") {
      const blocked = !isOpen(run.maze, run.c, run.r, run.d);
      run.action = { kind: blocked ? "bump" : "forward", t: 0, dur: blocked ? BUMP_SECONDS : FORWARD_SECONDS };
    } else if (kind === "left" || kind === "right") {
      run.action = { kind, t: 0, dur: TURN_SECONDS };
    } else throw new Error("알 수 없는 동작: " + kind);
    return run.action;
  }
  function finishAction(run) {
    const a = run.action;
    run.action = null;
    if (a.kind === "forward") {
      run.c += DIRS[run.d][0];
      run.r += DIRS[run.d][1];
      run.moves += 1;
      run.visited.add(run.c + "," + run.r);
      if (run.c === GOAL[0] && run.r === GOAL[1]) run.done = true;
    } else if (a.kind === "bump") run.bumps += 1;
    else if (a.kind === "left") { run.d = (run.d + 3) % 4; run.turns += 1; }
    else if (a.kind === "right") { run.d = (run.d + 1) % 4; run.turns += 1; }
    return a;
  }
  // Moves time forward; returns the finished action (or null).
  function advance(run, seconds) {
    run.time += seconds;
    if (!run.action) return null;
    run.action.t += seconds;
    return run.action.t + 1e-9 >= run.action.dur ? finishAction(run) : null;
  }
  // Where to draw the robot right now (mid-action positions included).
  function pose(run) {
    const base = center(run.c, run.r);
    let x = base.x, y = base.y, h = run.d * 90;
    const a = run.action;
    if (a) {
      const k = Math.min(1, a.t / a.dur);
      const ease = k * k * (3 - 2 * k);
      if (a.kind === "forward") { x += DIRS[run.d][0] * CELL * ease; y += DIRS[run.d][1] * CELL * ease; }
      if (a.kind === "bump") { const push = Math.sin(k * Math.PI) * 9; x += DIRS[run.d][0] * push; y += DIRS[run.d][1] * push; }
      if (a.kind === "left") h -= 90 * ease;
      if (a.kind === "right") h += 90 * ease;
    }
    return { x, y, h };
  }

  return { COLS, ROWS, CELL, X0, Y0, GOAL, DIRS, FORWARD_SECONDS, TURN_SECONDS, makeMaze, distance, center, createRun, sensors, state, start, advance, pose };
})();
if (typeof module !== "undefined") module.exports = MazeCore;

if (typeof document !== "undefined") (() => {
  const W = 900, H = 540;
  const { COLS, ROWS, CELL, X0, Y0, GOAL, DIRS } = MazeCore;
  const TIME_LIMIT = 90;

  const $ = id => document.getElementById(id);
  const cv = $("mazeWorld");
  if (!cv) return;
  const ctx = cv.getContext("2d");
  const codeEditor = $("mazeCode");

  const EXAMPLES = {
    python: [
      "# 오른손 법칙: 오른쪽 벽을 짚고 따라가면 출구가 나와요",
      "while not maze.at_goal():",
      "    if not maze.wall_right():     # 오른쪽이 뚫려 있으면",
      "        maze.turn_right()",
      "        maze.forward()",
      "    elif not maze.wall_front():   # 앞이 뚫려 있으면",
      "        maze.forward()",
      "    else:                         # 막혔으면 왼쪽으로 돌기",
      "        maze.turn_left()",
      "",
      "print(\"탈출! 도착한 칸:\", maze.position())"
    ].join("\n"),
    ros2: [
      "import rclpy",
      "from rclpy.node import Node",
      "from geometry_msgs.msg import Twist",
      "from sensor_msgs.msg import LaserScan",
      "",
      "",
      "class MazeSolver(Node):",
      "    def __init__(self):",
      "        super().__init__(\"maze_solver\")",
      "        self.cmd = self.create_publisher(Twist, \"/cmd_vel\", 10)",
      "        self.create_subscription(LaserScan, \"/scan\", self.on_scan, 10)",
      "",
      "    def on_scan(self, msg):",
      "        right, front, left = msg.ranges   # 벽까지 거리 (px), 50보다 크면 뚫린 쪽",
      "        twist = Twist()   # Twist 한 번 = 동작 한 번",
      "        if right > 50:",
      "            twist.angular.z = -1.0   # 오른쪽으로 90° 돌고",
      "            twist.linear.x = 1.0     # 한 칸 전진",
      "        elif front > 50:",
      "            twist.linear.x = 1.0",
      "        else:",
      "            twist.angular.z = 1.0    # 왼쪽으로 90° 돌기",
      "        self.cmd.publish(twist)",
      "",
      "",
      "def main():",
      "    rclpy.init()",
      "    node = MazeSolver()",
      "    rclpy.spin(node)",
      "    node.destroy_node()",
      "    rclpy.shutdown()",
      "",
      "",
      "main()"
    ].join("\n")
  };
  const BLOCK_EXAMPLE = [
    ["untilGoal", []],
    ["mazeIf", [2]], ["mazeRight", []], ["mazeForward", [1]],
    ["else", []],
    ["mazeIf", [1]], ["mazeForward", [1]],
    ["else", []], ["mazeLeft", []],
    ["end", []],
    ["end", []],
    ["end", []]
  ];

  const st = {
    maze: null,
    run: null,
    queue: [],
    pending: null,
    running: false,
    worker: null,
    watchdog: null,
    language: "python",
    latestRun: null,
    trail: [],
    last: 0
  };
  let palette = null;

  function readPalette() {
    const css = getComputedStyle(document.documentElement);
    const v = name => css.getPropertyValue(name).trim();
    palette = { scene: v("--scene"), grid: v("--scene-grid"), line: v("--line"), surface: v("--surface"), text: v("--text"), muted: v("--muted"), lime: v("--lime"), cyan: v("--cyan"), accent: v("--accent-2"), danger: v("--danger") };
  }
  new MutationObserver(() => { readPalette(); draw(); }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  const state = () => MazeCore.state(st.run);

  // ---------- UI helpers ----------
  function log(text, type = "") {
    const out = $("mazeOutput");
    if (out.querySelector(".muted")) out.innerHTML = "";
    const row = document.createElement("div");
    const time = document.createElement("time");
    const span = document.createElement("span");
    const d = new Date();
    row.className = "log " + type;
    time.textContent = String(d.getMinutes()).padStart(2, "0") + ":" + String(d.getSeconds()).padStart(2, "0");
    span.textContent = text;
    row.append(time, span);
    out.append(row);
    out.scrollTop = out.scrollHeight;
  }
  function setStatus(text, type = "") {
    const el = $("mazeStatus");
    el.className = "state " + type;
    el.replaceChildren(document.createElement("i"), document.createTextNode(text));
    $("mazeEditorStatus").textContent = type === "running" ? "RUNNING" : type === "error" ? "ERROR" : "READY";
  }
  function clock(seconds) {
    const m = Math.floor(seconds / 60), s = seconds - m * 60;
    return String(m).padStart(2, "0") + ":" + s.toFixed(1).padStart(4, "0");
  }
  function metrics() {
    const r = st.run;
    $("mazeVisited").replaceChildren(document.createTextNode(r.visited.size + " "), Object.assign(document.createElement("small"), { textContent: "/ " + COLS * ROWS + "칸" }));
    $("mazeTime").textContent = clock(r.time);
    $("mazeHits").replaceChildren(document.createTextNode(r.bumps + " "), Object.assign(document.createElement("small"), { textContent: "회" }));
  }
  function buttons() {
    $("mazeRun").disabled = st.running;
    $("mazeStop").disabled = !st.running;
  }

  function reset(newMaze = false) {
    if (st.running) stop(false);
    if (newMaze || !st.maze) st.maze = MazeCore.makeMaze();
    st.run = MazeCore.createRun(st.maze);
    st.queue = [];
    st.pending = null;
    st.trail = [MazeCore.center(0, 0)];
    setStatus("대기 중");
    metrics();
    draw();
  }

  // ---------- simulation ----------
  function step(dt) {
    if (!st.running) return;
    const run = st.run;
    const finished = MazeCore.advance(run, dt);
    if (finished) {
      if (finished.kind === "forward") {
        st.trail.push(MazeCore.center(run.c, run.r));
        if (st.trail.length > 2000) st.trail.shift();
        if (run.done) log("출구 도착! 기록 " + clock(run.time), "ok");
      }
      if (finished.kind === "bump") log("앞이 벽이라 부딪혔어요. 움직이기 전에 앞 센서를 확인해 보세요.", "error");
      nextAction();
    }
    metrics();
  }
  // Runs queued actions one after another, then answers the worker.
  function nextAction() {
    const p = st.pending;
    if (!p) return;
    if (st.run.done) st.queue = [];
    while (st.queue.length) {
      const kind = st.queue.shift();
      const action = MazeCore.start(st.run, kind);
      if (action.kind === "bump") { p.bumped = true; st.queue = []; }
      return;
    }
    st.pending = null;
    p.reply(Object.assign(state(), { ok: !p.bumped }));
  }

  function command(msg) {
    const reply = result => st.worker && st.worker.postMessage({ type: "result", id: msg.id, result });
    const args = msg.args || [];
    switch (msg.name) {
      case "maze_state": reply(state()); return;
      case "maze_forward": {
        if (st.pending) throw new Error("이미 움직이는 중이에요.");
        const cells = Number(args[0]);
        if (!Number.isInteger(cells) || cells < 1 || cells > 20) throw new Error("forward()에는 1~20 사이 정수 칸 수를 주세요.");
        st.queue = Array(cells).fill("forward");
        st.pending = { reply, bumped: false };
        nextAction();
        return;
      }
      case "maze_turn": {
        if (st.pending) throw new Error("이미 움직이는 중이에요.");
        const side = args[0];
        if (side !== "left" && side !== "right") throw new Error("회전 방향은 left 또는 right예요.");
        st.queue = [side];
        st.pending = { reply, bumped: false };
        nextAction();
        return;
      }
      default: throw new Error("알 수 없는 명령: " + msg.name);
    }
  }

  // ---------- rendering ----------
  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function draw() {
    if (!palette) readPalette();
    const p = palette;
    const run = st.run;
    ctx.setTransform(cv.width / W, 0, 0, cv.height / H, 0, 0);
    ctx.fillStyle = p.scene;
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = p.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= W; x += 50) { ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, H); }
    for (let y = 0; y <= H; y += 50) { ctx.moveTo(0, y + 0.5); ctx.lineTo(W, y + 0.5); }
    ctx.stroke();

    // visited cells
    ctx.fillStyle = p.cyan;
    ctx.globalAlpha = 0.1;
    run.visited.forEach(key => {
      const [c, r] = key.split(",").map(Number);
      ctx.fillRect(X0 + c * CELL + 2, Y0 + r * CELL + 2, CELL - 4, CELL - 4);
    });
    ctx.globalAlpha = 1;

    // start and goal cells
    const goal = MazeCore.center(GOAL[0], GOAL[1]);
    ctx.fillStyle = p.lime;
    ctx.globalAlpha = run.done ? 0.35 : 0.18;
    ctx.fillRect(X0 + GOAL[0] * CELL + 3, Y0 + GOAL[1] * CELL + 3, CELL - 6, CELL - 6);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = p.lime;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(goal.x - 7, goal.y + 12);
    ctx.lineTo(goal.x - 7, goal.y - 12);
    ctx.lineTo(goal.x + 9, goal.y - 7);
    ctx.lineTo(goal.x - 7, goal.y - 2);
    ctx.stroke();
    ctx.fillStyle = p.muted;
    ctx.font = "11px Consolas, monospace";
    ctx.textAlign = "center";
    ctx.fillText("EXIT", goal.x, Y0 + ROWS * CELL + 16);
    ctx.fillText("START", X0 + CELL / 2, Y0 - 8);

    // trail through cell centers
    if (st.trail.length > 1) {
      ctx.beginPath();
      st.trail.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
      ctx.strokeStyle = p.cyan;
      ctx.globalAlpha = 0.45;
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 5]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }

    // walls: each cell draws its east and south walls, plus the outer north and west edges
    ctx.strokeStyle = p.accent;
    ctx.lineWidth = 5;
    ctx.lineCap = "round";
    ctx.beginPath();
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      const x = X0 + c * CELL, y = Y0 + r * CELL;
      if (!st.maze[r][c][0]) { ctx.moveTo(x + CELL, y); ctx.lineTo(x + CELL, y + CELL); }
      if (!st.maze[r][c][1]) { ctx.moveTo(x, y + CELL); ctx.lineTo(x + CELL, y + CELL); }
      if (r === 0) { ctx.moveTo(x, y); ctx.lineTo(x + CELL, y); }
      if (c === 0) { ctx.moveTo(x, y); ctx.lineTo(x, y + CELL); }
    }
    ctx.stroke();
    ctx.lineCap = "butt";

    // distance beams from the robot to the walls (only when it stands still)
    const pose = MazeCore.pose(run);
    const dist = MazeCore.sensors(run);
    if (!run.action) {
      ctx.strokeStyle = p.cyan;
      ctx.globalAlpha = 0.7;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      [3, 0, 1].forEach((turn, i) => {
        const [dx, dy] = DIRS[(run.d + turn) % 4];
        ctx.moveTo(pose.x + dx * 12, pose.y + dy * 12);
        ctx.lineTo(pose.x + dx * (dist[i] - 3), pose.y + dy * (dist[i] - 3));
      });
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }

    // robot: the same walking character as the driving lab, with a simple fallback until it loads
    const walking = Boolean(st.running && run.action);
    if (!(window.RobotSprite && window.RobotSprite.draw(ctx, pose.x, pose.y, pose.h, walking, run.time, 0.78))) {
    ctx.save();
    ctx.translate(pose.x, pose.y);
    ctx.rotate(pose.h * Math.PI / 180);
    ctx.fillStyle = p.line;
    ctx.fillRect(-10, -17, 16, 5);
    ctx.fillRect(-10, 12, 16, 5);
    roundRect(-14, -13, 28, 26, 7);
    ctx.fillStyle = p.text;
    ctx.fill();
    ctx.strokeStyle = p.scene;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = p.cyan;
    [[11, 0], [4, -9], [4, 9]].forEach(([x, y]) => { ctx.beginPath(); ctx.arc(x, y, 2.6, 0, Math.PI * 2); ctx.fill(); });
    ctx.fillStyle = p.scene;
    ctx.beginPath();
    ctx.moveTo(8, 0);
    ctx.lineTo(-3, -6);
    ctx.lineTo(-3, 6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    }

    // readouts
    ctx.font = "12px Consolas, monospace";
    ctx.fillStyle = p.muted;
    ctx.textAlign = "left";
    ctx.fillText("distances L " + dist[0] + " · F " + dist[1] + " · R " + dist[2] + " px", X0 + CELL + 12, 32);
    ctx.textAlign = "right";
    ctx.fillText("cell (" + run.c + ", " + run.r + ") · heading " + run.d * 90 + "°", W - 50, 32);
  }

  function frame(t) {
    if (!st.last) st.last = t;
    const dt = Math.min((t - st.last) / 1000, 0.05);
    st.last = t;
    step(dt);
    if (!$("mazePage").hidden) draw();
    requestAnimationFrame(frame);
  }

  // ---------- running code ----------
  function finish(kind, error) {
    clearTimeout(st.watchdog);
    if (st.worker) st.worker.terminate();
    st.worker = null;
    st.running = false;
    st.pending = null;
    st.queue = [];
    st.run.action = null;
    if (kind === "error") {
      setStatus("오류 발생", "error");
      log(error || "코드 실행 오류", "error");
      errors.show(error || "코드 실행 오류");
    } else if (st.run.done) {
      setStatus("미션 성공", "ok");
      log("미션 성공 · " + clock(st.run.time) + " 만에 미로를 빠져나왔어요.", "ok");
    } else {
      setStatus("실행 완료");
      log("코드 실행이 끝났어요. 아직 출구에 도착하지 못했어요.");
    }
    buttons();
    draw();
    onRunFinished(kind, error);
  }

  function stop(announce = true) {
    clearTimeout(st.watchdog);
    if (st.worker) st.worker.terminate();
    st.worker = null;
    st.running = false;
    st.pending = null;
    st.queue = [];
    if (st.run) st.run.action = null;
    buttons();
    if (announce) { setStatus("중지됨"); log("실행을 중지했어요.", "error"); }
  }

  function run() {
    if (st.running) return;
    const language = langSelect.value;
    const source = codeEditor.value.trim();
    const blocks = language === "blocks" ? blockCommands() : null;
    if (language === "blocks" ? !blocks.length : !source) {
      log(language === "blocks" ? "작업 공간에 블록을 놓거나 '예제 불러오기'를 눌러 주세요." : "실행할 코드를 입력하거나 '예제 불러오기'를 눌러 주세요.", "error");
      return;
    }
    reset(false);
    st.language = language;
    st.latestRun = null;
    submitButton.disabled = true;
    st.running = true;
    setStatus("실행 중", "running");
    errors.clear();
    buttons();
    log({ python: "Python", ros2: "ROS 2", blocks: "블록" }[language] + " 미로 탐색 코드 실행을 시작합니다.");
    try {
      st.worker = new Worker("./control-worker.js");
      st.worker.onmessage = event => {
        const m = event.data;
        if (m.type === "log") { log(m.message); return; }
        if (m.type === "command") {
          try { command(m); } catch (err) { st.worker && st.worker.postMessage({ type: "result", id: m.id, error: err.message }); }
          return;
        }
        if (m.type === "done") finish("done");
        else if (m.type === "error") finish("error", m.message);
      };
      st.worker.onerror = event => finish("error", event.message);
      st.worker.postMessage({ type: "run", language, lab: "maze", code: source, blocks });
      st.watchdog = setTimeout(() => { if (st.running) { stop(false); setStatus("중지됨"); log(TIME_LIMIT + "초 제한으로 자동 중지했어요.", "error"); afterRun("timeout"); } }, TIME_LIMIT * 1000);
    } catch (err) {
      finish("error", err.message);
    }
  }

  function lines() {
    const count = Math.max(1, codeEditor.value.split("\n").length);
    $("mazeNums").replaceChildren(...Array.from({ length: count }, (_, i) => Object.assign(document.createElement("span"), { textContent: String(i + 1) })));
  }
  function resize() {
    const r = cv.getBoundingClientRect();
    if (!r.width) return;
    const d = devicePixelRatio || 1;
    cv.width = Math.round(r.width * d);
    cv.height = Math.round(r.height * d);
    draw();
  }

  $("mazeRun").addEventListener("click", run);
  $("mazeStop").addEventListener("click", () => stop(true));
  $("mazeReset").addEventListener("click", () => { const wasRunning = st.running; reset(true); st.latestRun = null; submitButton.disabled = true; log((wasRunning ? "실행을 멈추고 " : "") + "새 미로를 만들었어요."); });
  $("mazeExample").addEventListener("click", loadExample);
  $("mazeClear").addEventListener("click", () => { $("mazeOutput").innerHTML = '<div class="log muted"><time>--:--</time><span>로그를 지웠어요.</span></div>'; });
  codeEditor.addEventListener("input", lines);
  codeEditor.addEventListener("scroll", () => { $("mazeNums").scrollTop = codeEditor.scrollTop; });
  codeEditor.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); run(); }
    if (event.key === "Tab") { event.preventDefault(); const a = codeEditor.selectionStart, b = codeEditor.selectionEnd; codeEditor.setRangeText("    ", a, b, "end"); lines(); }
  });
  addEventListener("resize", resize);

  // ---------------- language, blocks editor, leaderboard and AI tips ----------------
  const langSelect = $("mazeLanguage");
  const blocksPanel = $("mazeBlocksPanel");
  const editRow = $("mazeEditRow");
  const workspace = $("mazeBlocksWorkspace");
  const paletteEl = $("mazeBlockPalette");
  const drafts = { python: "", ros2: "" };
  const FILES = { python: "maze_mission.py", ros2: "maze_node.py", blocks: "maze_mission.blocks" };
  const SIDE_NAMES = ["왼쪽", "앞", "오른쪽"];
  const pythonRows = Array.from(document.querySelectorAll("#mazeApi .apirow"), row => [row.querySelector("code").textContent, row.querySelector("span").textContent]);
  const API_ROWS = {
    python: pythonRows,
    ros2: [
      ["create_publisher(Twist, \"/cmd_vel\", 10)", "Twist 한 번 = 동작 한 번"],
      ["twist.angular.z = 1.0 / -1.0", "왼쪽 / 오른쪽으로 90° 회전"],
      ["twist.linear.x = 1.0", "(회전 뒤) 한 칸 전진"],
      ["create_subscription(LaserScan, \"/scan\", cb, 10)", "거리 센서 (msg.ranges)"],
      ["right, front, left = msg.ranges", "벽까지 거리 px · 50보다 크면 뚫림"],
      ["create_subscription(Odometry, \"/odom\", cb, 10)", "위치·방향 (y축 위쪽)"],
      ["rclpy.spin(node)", "출구에 도착하면 종료"]
    ],
    blocks: [
      ["출구에 도착할 때까지 반복 · 끝", "탈출할 때까지 반복"],
      ["만약 [왼쪽/앞/오른쪽]이 뚫려 있으면", "그쪽에 벽이 없으면 실행"],
      ["아니면 · 끝", "조건이 아닐 때 · 블록 닫기"],
      ["앞으로 · 칸", "한 칸씩 전진 (벽이면 멈춤)"],
      ["왼쪽으로 돌기 · 오른쪽으로 돌기", "제자리에서 90° 회전"],
      ["반복 · 끝 블록까지", "묶은 블록 반복"],
      ["기다리기 · 로그 출력", "잠깐 대기 · 메시지 표시"]
    ]
  };

  function updateLanguage() {
    if (st.language !== "blocks") drafts[st.language] = codeEditor.value;
    const next = langSelect.value;
    st.language = next;
    $("mazeFilename").textContent = FILES[next];
    const isBlocks = next === "blocks";
    blocksPanel.hidden = !isBlocks;
    editRow.hidden = isBlocks;
    if (!isBlocks) { codeEditor.value = drafts[next] || ""; lines(); }
    document.querySelectorAll("#mazeApi .apirow").forEach((row, i) => {
      const [code, desc] = API_ROWS[next][i] || ["", ""];
      row.querySelector("code").textContent = code;
      row.querySelector("span").textContent = desc;
      row.title = code + " — " + desc;
    });
  }

  const LIBRARY = {
    mazeForward: { label: "앞으로", kind: "move", category: "move", inputs: [{ value: 1, unit: "칸" }] },
    mazeLeft: { label: "왼쪽으로 돌기", kind: "move", category: "move", inputs: [] },
    mazeRight: { label: "오른쪽으로 돌기", kind: "move", category: "move", inputs: [] },
    mazeIf: { label: "만약", kind: "logic", category: "sensor", inputs: [{ options: SIDE_NAMES, value: 1, unit: "쪽이 뚫려 있으면" }] },
    else: { label: "아니면", kind: "logic", category: "sensor", inputs: [] },
    untilGoal: { label: "출구에 도착할 때까지 반복", kind: "logic", category: "control", inputs: [] },
    repeat: { label: "반복", kind: "logic", category: "control", inputs: [{ value: 4, unit: "번" }] },
    end: { label: "끝", kind: "logic", category: "control", inputs: [] },
    wait: { label: "기다리기", kind: "control", category: "control", inputs: [{ value: 0.5, unit: "초" }] },
    log: { label: "로그 출력", kind: "output", category: "output", inputs: [{ value: "미로를 탐색합니다", text: true }] }
  };
  const OPENERS = ["mazeIf", "untilGoal", "repeat"];
  let dragged = null;

  function createPiece(name, values) {
    const meta = LIBRARY[name];
    const piece = document.createElement("div");
    piece.className = "block-piece block-" + meta.kind;
    piece.dataset.name = name;
    piece.draggable = true;
    piece.append(Object.assign(document.createElement("span"), { className: "block-label", textContent: meta.label }));
    meta.inputs.forEach((spec, i) => {
      if (spec.pre) piece.append(Object.assign(document.createElement("span"), { className: "block-unit", textContent: spec.pre }));
      const value = values && values[i] !== undefined ? values[i] : spec.value;
      let input;
      if (spec.options) {
        input = document.createElement("select");
        spec.options.forEach((label, index) => input.append(new Option(label, String(index))));
        input.value = String(value);
      } else {
        input = document.createElement("input");
        input.type = spec.text ? "text" : "number";
        input.value = value;
        if (!spec.text) input.step = "any";
      }
      input.setAttribute("aria-label", meta.label + " 값 " + (i + 1));
      piece.append(input);
      if (spec.unit) piece.append(Object.assign(document.createElement("span"), { className: "block-unit", textContent: spec.unit }));
    });
    const remove = Object.assign(document.createElement("button"), { type: "button", textContent: "×", title: "블록 제거" });
    remove.setAttribute("aria-label", "블록 제거");
    remove.onclick = () => { piece.remove(); refreshWorkspace(); };
    piece.append(EditorTools.moveButtons(piece, refreshWorkspace), remove);
    piece.addEventListener("dragstart", event => { dragged = piece; piece.classList.add("dragging"); event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", "existing"); });
    piece.addEventListener("dragend", () => { piece.classList.remove("dragging"); dragged = null; clearMarkers(); });
    return piece;
  }

  function refreshWorkspace() {
    workspace.querySelector(".block-drop-hint").hidden = Boolean(workspace.querySelector(".block-piece"));
    let depth = 0;
    workspace.querySelectorAll(".block-piece").forEach(piece => {
      const name = piece.dataset.name;
      if (name === "end") depth = Math.max(0, depth - 1);
      piece.style.marginLeft = (name === "else" ? Math.max(0, depth - 1) : depth) * 22 + "px";
      if (OPENERS.includes(name)) depth++;
    });
  }
  function addPiece(name, values, before = null) {
    workspace.insertBefore(createPiece(name, values), before || workspace.querySelector(".block-drop-hint"));
    refreshWorkspace();
  }
  const clearMarkers = () => workspace.querySelectorAll(".drop-before,.drop-after").forEach(el => el.classList.remove("drop-before", "drop-after"));
  function dropTarget(event) {
    const target = event.target.closest(".block-piece");
    if (!target || target === dragged) return { before: workspace.querySelector(".block-drop-hint") };
    const before = event.clientY < target.getBoundingClientRect().top + target.offsetHeight / 2;
    target.classList.toggle("drop-before", before);
    target.classList.toggle("drop-after", !before);
    return { before: before ? target : target.nextElementSibling };
  }
  function renderPalette(category) {
    paletteEl.replaceChildren();
    Object.entries(LIBRARY).filter(([, meta]) => meta.category === category).forEach(([name, meta]) => {
      const button = Object.assign(document.createElement("button"), { type: "button", className: "palette-block palette-" + meta.kind, textContent: meta.label, draggable: true });
      button.setAttribute("aria-label", meta.label + " 블록을 끌거나 눌러 추가");
      button.onclick = () => addPiece(name);
      button.addEventListener("dragstart", event => { dragged = null; event.dataTransfer.effectAllowed = "copy"; event.dataTransfer.setData("text/plain", "new:" + name); });
      paletteEl.append(button);
    });
  }
  const categoryButtons = Array.from(document.querySelectorAll("#mazeBlockCategories .block-category"));
  categoryButtons.forEach(button => button.addEventListener("click", () => {
    categoryButtons.forEach(item => item.classList.toggle("active", item === button));
    renderPalette(button.dataset.category);
  }));
  workspace.addEventListener("dragover", event => { event.preventDefault(); clearMarkers(); dropTarget(event); });
  workspace.addEventListener("drop", event => {
    event.preventDefault();
    const { before } = dropTarget(event);
    const data = event.dataTransfer.getData("text/plain");
    if (dragged) workspace.insertBefore(dragged, before || workspace.querySelector(".block-drop-hint"));
    else if (data.startsWith("new:")) addPiece(data.slice(4), undefined, before);
    clearMarkers();
    refreshWorkspace();
  });
  $("mazeClearBlocks").addEventListener("click", () => { workspace.querySelectorAll(".block-piece").forEach(piece => piece.remove()); refreshWorkspace(); });

  function blockCommands() {
    return Array.from(workspace.querySelectorAll(".block-piece"), piece => {
      const name = piece.dataset.name;
      const inputs = Array.from(piece.querySelectorAll("input, select"), input => input.value);
      if (["end", "else", "untilGoal", "mazeLeft", "mazeRight"].includes(name)) return { name };
      if (name === "mazeIf") return { name, side: Number(inputs[0]) };
      if (name === "mazeForward" || name === "repeat") return { name, value: Number(inputs[0]) };
      if (name === "wait") return { name, value: Number(inputs[0]) * 1000 };
      if (name === "log") return { name, value: inputs[0] };
      return { name };
    });
  }

  function loadExample() {
    if (st.language === "blocks") {
      if (!EditorTools.confirmBlocks(workspace)) return;
      workspace.querySelectorAll(".block-piece").forEach(piece => piece.remove());
      BLOCK_EXAMPLE.forEach(([name, values]) => addPiece(name, values));
      EditorTools.markExample(workspace);
    } else {
      if (!EditorTools.confirmCode(codeEditor.value, Object.values(EXAMPLES))) return;
      EditorTools.replaceCode(codeEditor, EXAMPLES[st.language]);
      drafts[st.language] = codeEditor.value;
    }
    errors.reset();
    log("예제를 불러왔어요.");
  }

  // leaderboard (maze records only)
  const board = document.createElement("section");
  board.className = "leaderboard";
  board.innerHTML = '<div class="lb-head"><div><small>PLAYER RECORDS</small><b>미로 탐색 리더보드</b></div><button id="mazeLbRefresh" type="button">새로고침</button></div><label class="lb-input" hidden>한 줄 메시지 <input id="mazeLbMessage" maxlength="80" placeholder="기록과 함께 남길 한 줄 (선택)" autocomplete="off"></label><button id="mazeLbSubmit" class="lb-submit" type="button" disabled hidden>실행 기록 제출</button><ol id="mazeLbList" class="lb-list"><li class="lb-empty">기록을 불러오는 중…</li></ol><div class="lb-history-head">내 최근 실행</div><ul id="mazeHistoryList" class="history-list"><li class="lb-empty">로그인하면 개인 기록을 확인할 수 있어요.</li></ul>';
  document.querySelector("#mazePage .sim .console").insertAdjacentElement("afterend", board);
  const lbList = $("mazeLbList"), historyList = $("mazeHistoryList"), submitButton = $("mazeLbSubmit"), messageInput = $("mazeLbMessage");
  const user = () => (typeof currentUser !== "undefined" ? currentUser : null);
  const apiBase = () => (typeof API_BASE !== "undefined" ? API_BASE : "/api");
  const langLabel = code => (typeof LANGUAGE_LABELS !== "undefined" && LANGUAGE_LABELS[code]) || code || "—";
  const emptyRow = (list, text) => list.replaceChildren(Object.assign(document.createElement("li"), { className: "lb-empty", textContent: text }));

  function renderBoard(entries) {
    if (!entries.length) return emptyRow(lbList, "아직 성공 기록이 없어요.");
    lbList.replaceChildren(...entries.map((entry, index) => {
      const row = document.createElement("li");
      const info = Object.assign(document.createElement("span"), { className: "lb-player-info" });
      info.append(Object.assign(document.createElement("span"), { className: "lb-name", textContent: entry.player_name }));
      if (entry.message) info.append(Object.assign(document.createElement("small"), { className: "lb-message", textContent: entry.message, title: entry.message }));
      row.append(
        Object.assign(document.createElement("span"), { className: "lb-rank", textContent: String(index + 1).padStart(2, "0") }),
        info,
        Object.assign(document.createElement("small"), { className: "lb-language", textContent: langLabel(entry.language) }),
        Object.assign(document.createElement("b"), { className: "lb-score", textContent: Number(entry.score).toLocaleString() + "점" })
      );
      return row;
    }));
  }
  function renderHistory(entries) {
    if (!entries.length) return emptyRow(historyList, "아직 제출한 미로 탐색 기록이 없어요.");
    historyList.replaceChildren(...entries.map(entry => {
      const row = document.createElement("li");
      row.append(
        Object.assign(document.createElement("span"), { className: "lb-time", textContent: new Date(entry.created_at).toLocaleDateString() }),
        Object.assign(document.createElement("small"), { className: "lb-language", textContent: langLabel(entry.language) }),
        Object.assign(document.createElement("span"), { className: "lb-result" + (entry.success ? "" : " fail"), textContent: entry.success ? "성공" : "미션 미완료" }),
        Object.assign(document.createElement("span"), { className: "lb-score", textContent: Number(entry.score).toLocaleString() + "점" })
      );
      return row;
    }));
  }
  async function refreshBoard() {
    const signedIn = Boolean(user());
    board.querySelector(".lb-input").hidden = !signedIn;
    submitButton.hidden = !signedIn;
    try {
      const response = await fetch(apiBase() + "/leaderboard?limit=5&lab=maze");
      if (!response.ok) throw new Error("API unavailable");
      renderBoard((await response.json()).entries || []);
    } catch (_) { emptyRow(lbList, "기록 서버에 연결할 수 없어요."); }
    if (!signedIn) return emptyRow(historyList, "로그인하면 성공 기록을 리더보드에 올리고, 내 실행 기록도 여기서 볼 수 있어요.");
    try {
      const response = await fetch(apiBase() + "/runs?limit=5&lab=maze");
      if (!response.ok) throw new Error("API unavailable");
      renderHistory((await response.json()).entries || []);
    } catch (_) { emptyRow(historyList, "기록 서버에 연결할 수 없어요."); }
  }
  async function submitRun() {
    if (!st.latestRun) return;
    submitButton.disabled = true;
    submitButton.textContent = "저장 중…";
    try {
      const response = await fetch(apiBase() + "/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lab: "maze", message: messageInput.value.trim(), ...st.latestRun })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "기록을 저장하지 못했어요.");
      log("실행 기록 저장 · " + Number(data.run.score).toLocaleString() + "점", "ok");
      st.latestRun = null;
      await refreshBoard();
    } catch (error) {
      log(error.message || "기록 서버에 연결할 수 없어요.", "error");
      submitButton.disabled = false;
    } finally { submitButton.textContent = "실행 기록 제출"; }
  }
  submitButton.addEventListener("click", submitRun);
  $("mazeLbRefresh").addEventListener("click", refreshBoard);

  // AI tips after three failed runs in a row
  const hintBox = $("mazeHint"), hintBody = $("mazeHintBody"), hintMeta = $("mazeHintMeta"), hintLogin = $("mazeHintLogin");
  let failStreak = 0;
  let lastHintKey = "";
  $("mazeHintClose").addEventListener("click", () => { hintBox.hidden = true; });
  let offered = null;
  hintLogin.addEventListener("click", () => {
    if (hintBox.dataset.state === "offer" && offered) { lastHintKey = signature(); requestHint(...offered); return; }
    if (typeof loginDialog !== "undefined") loginDialog.showModal();
  });
  // After a failed run (before the automatic tip on the third), offer a tip on request.
  function offerHint(kind, error) {
    if (user() && typeof aiHintsEnabled !== "undefined" && !aiHintsEnabled) return;
    offered = [kind === "done" ? "incomplete" : kind, error];
    showHint("offer", (kind === "error" ? "코드를 실행하다 오류가 났어요. 오류 내용은 편집기 바로 아래에 있어요." : kind === "timeout" ? "시간 제한 안에 끝나지 않았어요." : "이번 실행은 목표에 닿지 못했어요.") + " 막혔다면 AI에게 원인을 물어볼 수 있어요.");
  }
  function showHint(kind, text, meta = "") {
    hintBox.hidden = false;
    hintBox.dataset.state = kind;
    hintBody.textContent = text;
    hintMeta.textContent = meta;
    hintLogin.hidden = kind !== "login" && kind !== "offer";
    hintLogin.textContent = kind === "offer" ? "AI 조언 받기" : "로그인";
  }
  const signature = () => st.language + "|" + (st.language === "blocks" ? JSON.stringify(blockCommands()) : codeEditor.value);
  async function requestHint(kind, error) {
    if (!user()) { showHint("login", (failStreak > 1 ? failStreak + "번 연속으로 " : "") + "미로를 빠져나오지 못했어요. 로그인하면 AI가 실패 원인과 고칠 방법을 알려 줘요."); lastHintKey = ""; return; }
    if (typeof aiHintsEnabled !== "undefined" && !aiHintsEnabled) return;
    showHint("loading", "AI가 마지막 실행을 살펴보고 있어요…", (failStreak > 1 ? failStreak + "번 연속 실패" : ""));
    const s = state();
    const payload = {
      lab: "maze",
      language: st.language,
      code: st.language === "blocks" ? "" : codeEditor.value,
      blocks: st.language === "blocks" ? blockCommands() : [],
      failures: failStreak,
      outcome: { kind, error: error || "", collisions: st.run.bumps, distancePx: st.run.moves * CELL, seconds: Math.round(st.run.time * 10) / 10, logs: Array.from(document.querySelectorAll("#mazeOutput .log span"), span => span.textContent).slice(-30) },
      scene: {
        maze: { cols: COLS, rows: ROWS, cell: s.cell, heading: s.heading, goal: s.goal, distances: s.distances, visited: s.visited, moves: s.moves, turns: st.run.turns }
      }
    };
    try {
      const response = await fetch(apiBase() + "/hint", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "AI 조언을 받지 못했어요.");
      showHint("tip", data.tip, (failStreak > 1 ? failStreak + "번 연속 실패 · " : "") + "AI가 코드와 실행 결과를 분석했어요");
    } catch (requestError) {
      lastHintKey = "";
      showHint("error", requestError.message || "AI 조언을 받지 못했어요.");
    }
  }
  function afterRun(kind, error) {
    if (kind === "done" && st.run.done) { failStreak = 0; lastHintKey = ""; hintBox.hidden = true; if (!user()) log("로그인하면 이 기록을 리더보드에 올릴 수 있어요."); return; }
    failStreak += 1;
    if (failStreak < 3) { offerHint(kind, error); return; }
    const key = signature();
    if (key === lastHintKey) return;
    lastHintKey = key;
    requestHint(kind === "done" ? "incomplete" : kind, error);
  }
  function onRunFinished(kind, error) {
    if (kind !== "error" && kind !== "timeout") {
      st.latestRun = { success: st.run.done, distancePx: st.run.moves * CELL, durationMs: Math.round(st.run.time * 1000), collisions: st.run.bumps, language: st.language };
      submitButton.disabled = false;
    }
    afterRun(kind, error);
  }

  langSelect.addEventListener("change", updateLanguage);
  renderPalette("move");
  refreshWorkspace();
  EditorTools.persist({ lab: "maze", editor: codeEditor, select: langSelect, workspace, drafts, addBlock: name => addPiece(name), refreshBlocks: refreshWorkspace, applyLanguage: updateLanguage });
  EditorTools.mobileRun($("mazeExample").parentElement, $("mazeRun"), $("mazeStop"));
  EditorTools.lockWhileRunning($("mazeStop"), [langSelect, $("mazeExample")]);
  const errors = EditorTools.errorBox({ editor: codeEditor, nums: $("mazeNums"), workspace, foot: $("mazeExample").parentElement, select: langSelect, status: $("mazeEditorStatus"), hint: $("mazeHint") });

  reset(true);
  lines();
  requestAnimationFrame(frame);
  window.mazeLab = { show: () => { if (window.RobotSprite) window.RobotSprite.load(); requestAnimationFrame(resize); refreshBoard(); }, state, maze: () => st.maze };
})();
