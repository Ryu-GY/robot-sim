// RoboScript drawing lab: code moves the robot freely and it leaves a pen line behind, like turtle
// graphics. Screen coordinates: (0, 0) top-left, x right, y down, heading in degrees clockwise (0 = right).
const DrawCore = (() => {
  const W = 900, H = 540, HOME = { x: 450, y: 270, h: 0 };
  const rad = deg => deg * Math.PI / 180;

  // Pose after travelling `s` px along a path of constant curvature `k` (1/px, positive = clockwise).
  function along(pose, s, k) {
    const h0 = rad(pose.h);
    if (Math.abs(k) < 1e-9) return { x: pose.x + Math.cos(h0) * s, y: pose.y + Math.sin(h0) * s, h: pose.h };
    const h1 = h0 + k * s;
    return { x: pose.x + (Math.sin(h1) - Math.sin(h0)) / k, y: pose.y - (Math.cos(h1) - Math.cos(h0)) / k, h: pose.h + k * s * 180 / Math.PI };
  }

  // Speed level 1-10: 60 px/s and 90 deg/s per level; 0 draws instantly.
  const moveSpeed = level => 60 * level;
  const turnSpeed = level => 90 * level;

  // Each action is { dur (s), at(k) -> pose for 0 <= k <= 1 }; the pen draws along it when down.
  function moveAction(pose, distance, level) {
    const from = { ...pose };
    return { dur: level ? Math.abs(distance) / moveSpeed(level) : 0, at: k => along(from, distance * k, 0) };
  }
  function turnAction(pose, degrees, level) {
    const from = { ...pose };
    return { dur: level ? Math.abs(degrees) / turnSpeed(level) : 0, at: k => ({ x: from.x, y: from.y, h: from.h + degrees * k }) };
  }
  function gotoAction(pose, x, y, level) {
    const from = { ...pose };
    return { dur: level ? Math.hypot(x - from.x, y - from.y) / moveSpeed(level) : 0, at: k => ({ x: from.x + (x - from.x) * k, y: from.y + (y - from.y) * k, h: from.h }) };
  }
  // Turtle-style circle: the center is `radius` px to the robot's left (right when negative).
  function circleAction(pose, radius, extent, level) {
    const from = { ...pose };
    const length = Math.abs(radius) * rad(extent);
    return { dur: level ? length / moveSpeed(level) : 0, at: k => along(from, length * k, -1 / radius), arc: true };
  }
  // ROS 2: linear px/s and angular rad/s (positive = left, as in ROS) for `seconds`.
  function velocityAction(pose, linear, angular, seconds) {
    const from = { ...pose };
    if (Math.abs(linear) < 1e-9) return { dur: seconds, at: k => ({ x: from.x, y: from.y, h: from.h - angular * seconds * k * 180 / Math.PI }) };
    return { dur: seconds, at: k => along(from, linear * seconds * k, -angular / linear), arc: Math.abs(angular) > 1e-9 };
  }

  return { W, H, HOME, along, moveAction, turnAction, gotoAction, circleAction, velocityAction };
})();
if (typeof module !== "undefined") module.exports = DrawCore;

if (typeof document !== "undefined") (() => {
  const { W, H, HOME } = DrawCore;
  const TIME_LIMIT = 120;
  const PAPER = "#f6f2f7", INK = "#1d1724", GRID = "#e4dbe8";
  const SCALE = 2;

  const $ = id => document.getElementById(id);
  const cv = $("drawWorld");
  if (!cv) return;
  const ctx = cv.getContext("2d");
  const codeEditor = $("drawCode");
  // strokes live on their own canvas so they never need redrawing
  const paper = document.createElement("canvas");
  paper.width = W * SCALE;
  paper.height = H * SCALE;
  const pctx = paper.getContext("2d");
  pctx.scale(SCALE, SCALE);
  pctx.lineCap = "round";
  pctx.lineJoin = "round";

  const EXAMPLES = {
    python: [
      "# 정사각형을 10°씩 돌려 가며 꽃 그리기",
      "colors = [\"#e8505b\", \"#f59e0b\", \"#22a06b\", \"#2f80ed\", \"#9b51e0\"]",
      "pen.speed(10)   # 1(느림) ~ 10(빠름), 0은 바로 그리기",
      "pen.width(3)",
      "",
      "for i in range(18):",
      "    pen.color(colors[i % len(colors)])",
      "    for side in range(4):",
      "        pen.forward(120)",
      "        pen.right(90)",
      "    pen.right(20)",
      "",
      "pen.up()",
      "pen.goto(450, 470)",
      "pen.down()",
      "pen.color(\"#1d1724\")",
      "pen.circle(30)",
      "print(\"완성! 지금 위치:\", pen.position())"
    ].join("\n"),
    ros2: [
      "import rclpy",
      "from rclpy.node import Node",
      "from geometry_msgs.msg import Twist",
      "from turtlesim.srv import SetPen",
      "",
      "",
      "class Spiral(Node):",
      "    def __init__(self):",
      "        super().__init__(\"spiral\")",
      "        self.cmd = self.create_publisher(Twist, \"/turtle1/cmd_vel\", 10)",
      "        self.pen = self.create_client(SetPen, \"/turtle1/set_pen\")",
      "        self.create_timer(0.1, self.tick)",
      "        self.speed = 20.0",
      "        self.count = 0",
      "",
      "    def tick(self):",
      "        if self.count % 20 == 0:   # 2초마다 펜 색 바꾸기",
      "            req = SetPen.Request()",
      "            req.r, req.g, req.b = [(232, 80, 91), (47, 128, 237), (34, 160, 107)][self.count // 20 % 3]",
      "            req.width = 3",
      "            self.pen.call_async(req)",
      "        twist = Twist()",
      "        twist.linear.x = self.speed   # px/s",
      "        twist.angular.z = 3.0         # rad/s, 양수 = 왼쪽",
      "        self.cmd.publish(twist)",
      "        self.speed += 4.0             # 점점 빨라져서 나선이 돼요",
      "        self.count += 1",
      "        if self.count >= 120:",
      "            self.cmd.publish(Twist())",
      "            rclpy.shutdown()",
      "",
      "",
      "def main():",
      "    rclpy.init()",
      "    rclpy.spin(Spiral())",
      "",
      "",
      "main()"
    ].join("\n")
  };
  const BLOCK_EXAMPLE = [
    ["drawSpeed", [8]],
    ["drawWidth", [4]],
    ["drawColor", [0]],
    ["drawPenUp", []], ["drawGoto", [350, 330]], ["drawPenDown", []],
    ["repeat", [5]],
    ["drawForward", [200]],
    ["drawRight", [144]],
    ["end", []],
    ["drawColor", [4]],
    ["drawCircle", [40]]
  ];
  const COLORS = [["빨강", "#e8505b"], ["주황", "#f59e0b"], ["노랑", "#facc15"], ["초록", "#22a06b"], ["파랑", "#2f80ed"], ["보라", "#9b51e0"], ["검정", "#1d1724"], ["흰색", "#ffffff"]];

  const st = {
    pose: { ...HOME },
    pen: { down: true, color: INK, width: 3 },
    speed: 5,
    action: null,
    inked: 0,
    time: 0,
    outside: false,
    running: false,
    worker: null,
    watchdog: null,
    language: "python",
    last: 0
  };
  let palette = null;

  function readPalette() {
    const css = getComputedStyle(document.documentElement);
    const v = name => css.getPropertyValue(name).trim();
    palette = { scene: v("--scene"), grid: v("--scene-grid"), line: v("--line"), text: v("--text"), muted: v("--muted"), accent: v("--accent-2") };
  }
  new MutationObserver(() => { readPalette(); draw(); }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  const round1 = v => Math.round(v * 10) / 10;
  const heading = h => round1(((h % 360) + 360) % 360);
  function state() {
    return { pose: [round1(st.pose.x), round1(st.pose.y), heading(st.pose.h)], pen: { ...st.pen }, speed: st.speed, inked: Math.round(st.inked) };
  }

  // ---------- UI helpers ----------
  function log(text, type = "") {
    const out = $("drawOutput");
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
    const el = $("drawStatus");
    el.className = "state " + type;
    el.replaceChildren(document.createElement("i"), document.createTextNode(text));
    $("drawEditorStatus").textContent = type === "running" ? "RUNNING" : type === "error" ? "ERROR" : "READY";
  }
  function clock(seconds) {
    const m = Math.floor(seconds / 60), s = seconds - m * 60;
    return String(m).padStart(2, "0") + ":" + s.toFixed(1).padStart(4, "0");
  }
  function metrics() {
    $("drawInk").replaceChildren(document.createTextNode(Math.round(st.inked).toLocaleString() + " "), Object.assign(document.createElement("small"), { textContent: "px" }));
    $("drawTime").textContent = clock(st.time);
    const swatch = Object.assign(document.createElement("i"), { className: "pen-swatch" });
    swatch.style.background = st.pen.color;
    $("drawPen").replaceChildren(swatch, document.createTextNode(st.pen.down ? " 내림" : " 올림"), Object.assign(document.createElement("small"), { textContent: " " + st.pen.width + "px" }));
  }
  function buttons() {
    $("drawRun").disabled = st.running;
    $("drawStop").disabled = !st.running;
    $("drawUndo").disabled = st.running || !wiped;
  }

  // The last picture that was wiped, so "이전 그림" can bring it back (swapping it with the current one).
  let wiped = null;
  function snapshot() {
    const copy = document.createElement("canvas");
    copy.width = paper.width;
    copy.height = paper.height;
    copy.getContext("2d").drawImage(paper, 0, 0);
    return { canvas: copy, inked: st.inked };
  }
  function putPaper(snap) {
    pctx.save();
    pctx.setTransform(1, 0, 0, 1, 0, 0);
    pctx.clearRect(0, 0, paper.width, paper.height);
    pctx.drawImage(snap.canvas, 0, 0);
    pctx.restore();
    st.inked = snap.inked;
  }
  function clearPaper() {
    const hadInk = st.inked > 0;
    if (hadInk) { wiped = snapshot(); $("drawUndo").disabled = st.running; }
    pctx.clearRect(0, 0, W, H);
    st.inked = 0;
    return hadInk;
  }
  function restorePicture() {
    if (st.running || !wiped) return;
    const current = st.inked > 0 ? snapshot() : null;
    putPaper(wiped);
    wiped = current;
    $("drawUndo").disabled = !wiped;
    metrics();
    draw();
    log(current ? "지운 그림을 되살렸어요. 한 번 더 누르면 방금 그림으로 돌아가요." : "지운 그림을 되살렸어요.");
  }
  function resetRobot() {
    st.pose = { ...HOME };
    st.pen = { down: true, color: INK, width: 3 };
    st.speed = 5;
    st.action = null;
    st.time = 0;
    st.outside = false;
  }
  function reset() {
    if (st.running) stop(false);
    clearPaper();
    resetRobot();
    setStatus("대기 중");
    metrics();
    draw();
  }

  // ---------- drawing actions ----------
  function ink(from, to) {
    if (!st.pen.down) return;
    pctx.strokeStyle = st.pen.color;
    pctx.lineWidth = st.pen.width;
    pctx.beginPath();
    pctx.moveTo(from.x, from.y);
    pctx.lineTo(to.x, to.y);
    pctx.stroke();
    st.inked += Math.hypot(to.x - from.x, to.y - from.y);
  }
  function moveTo(next) {
    ink(st.pose, next);
    st.pose = next;
    const out = next.x < 0 || next.x > W || next.y < 0 || next.y > H;
    if (out && !st.outside) log("로봇이 종이 밖으로 나갔어요. 밖에서 그린 선은 보이지 않아요.", "error");
    st.outside = out;
  }
  // Plays an action from k = a.k to `k`; arcs are split into short chords so they look round.
  function playTo(a, k) {
    const steps = a.arc ? Math.max(1, Math.ceil((k - a.k) * 72)) : 1;
    for (let i = 1; i <= steps; i++) moveTo(a.at(a.k + (k - a.k) * i / steps));
    a.k = k;
  }
  function begin(action, reply) {
    if (st.action) throw new Error("이미 움직이는 중이에요.");
    action.k = 0;
    action.t = 0;
    action.reply = reply;
    if (action.dur <= 0) { playTo(action, 1); reply(state()); return; }
    st.action = action;
  }
  function step(dt) {
    if (!st.running) return;
    st.time += dt;
    const a = st.action;
    if (a) {
      a.t += dt;
      const k = Math.min(1, a.t / a.dur);
      playTo(a, k);
      if (k >= 1) { st.action = null; a.reply(state()); }
    }
    metrics();
  }

  // Korean color names accepted by pen.color(), e.g. "빨강" or "빨간색".
  const KOREAN_COLORS = {
    빨강: "red", 빨간: "red", 빨간색: "red", 주황: "orange", 노랑: "gold", 노란: "gold", 노란색: "gold",
    초록: "green", 초록색: "green", 연두: "yellowgreen", 파랑: "blue", 파란: "blue", 파란색: "blue", 하늘: "skyblue",
    남색: "navy", 남: "navy", 보라: "purple", 분홍: "hotpink", 검정: "black", 검은: "black", 검은색: "black",
    하양: "white", 흰: "white", 흰색: "white", 회색: "gray", 회: "gray", 갈색: "saddlebrown", 갈: "saddlebrown"
  };
  function command(msg) {
    const reply = result => st.worker && st.worker.postMessage({ type: "result", id: msg.id, result });
    const args = msg.args || [];
    const num = (value, what, min, max) => {
      const n = Number(value);
      if (!Number.isFinite(n) || n < min || n > max) throw new Error(what + "는 " + min + "~" + max + " 사이 숫자로 넣어 주세요.");
      return n;
    };
    switch (msg.name) {
      case "draw_state": reply(state()); return;
      case "draw_move": begin(DrawCore.moveAction(st.pose, num(args[0], "이동 거리", -2000, 2000), st.speed), reply); return;
      case "draw_turn": begin(DrawCore.turnAction(st.pose, num(args[0], "회전 각도", -3600, 3600), st.speed), reply); return;
      case "draw_goto": begin(DrawCore.gotoAction(st.pose, num(args[0], "x 좌표", -900, 1800), num(args[1], "y 좌표", -540, 1080), st.speed), reply); return;
      case "draw_circle": {
        const radius = num(args[0], "반지름", -1000, 1000);
        if (Math.abs(radius) < 1) throw new Error("반지름은 1px 이상이어야 해요.");
        begin(DrawCore.circleAction(st.pose, radius, num(args[1], "각도(extent)", 1, 360), st.speed), reply);
        return;
      }
      case "draw_velocity": {
        const v = Math.max(-600, Math.min(600, num(args[0], "linear.x", -1e6, 1e6)));
        const w = Math.max(-12, Math.min(12, num(args[1], "angular.z", -1e6, 1e6)));
        begin(DrawCore.velocityAction(st.pose, v, w, num(args[2], "시간", 0.01, 1)), reply);
        return;
      }
      case "draw_teleport": {
        const next = { x: num(args[0], "x 좌표", -900, 1800), y: num(args[1], "y 좌표", -540, 1080), h: args[2] === null || args[2] === undefined ? st.pose.h : num(args[2], "방향", -3600, 3600) };
        moveTo(next);
        reply(state());
        return;
      }
      case "draw_pen": {
        const [down, color, width] = args;
        if (typeof down === "boolean") st.pen.down = down;
        if (color !== undefined && color !== null) {
          const raw = String(color).trim();
          const text = KOREAN_COLORS[raw] || KOREAN_COLORS[raw.replace(/색$/, "")] || raw;
          if (!text || !CSS.supports("color", text)) throw new Error("'" + raw + "'은(는) 알 수 없는 색이에요. \"빨강\", \"red\", \"#ff8800\"처럼 써 주세요.");
          st.pen.color = text;
        }
        if (width !== undefined && width !== null) st.pen.width = num(width, "펜 굵기", 1, 40);
        metrics();
        reply(state());
        return;
      }
      case "draw_speed": st.speed = Math.round(num(args[0], "속도", 0, 10)); reply(state()); return;
      case "draw_clear": clearPaper(); reply(state()); return;
      default: throw new Error("알 수 없는 명령: " + msg.name);
    }
  }

  // ---------- rendering ----------
  function draw() {
    if (!palette) readPalette();
    const p = palette;
    ctx.setTransform(cv.width / W, 0, 0, cv.height / H, 0, 0);
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = GRID;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 50; x < W; x += 50) { ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, H); }
    for (let y = 50; y < H; y += 50) { ctx.moveTo(0, y + 0.5); ctx.lineTo(W, y + 0.5); }
    ctx.stroke();
    ctx.drawImage(paper, 0, 0, W, H);

    // robot (same character as the other labs) with a dot where the pen touches the paper
    const R = st.pose;
    const walking = Boolean(st.running && st.action);
    if (!(window.RobotSprite && window.RobotSprite.draw(ctx, R.x, R.y, R.h, walking, st.time, 0.7))) {
      ctx.beginPath();
      ctx.arc(R.x, R.y, 13, 0, Math.PI * 2);
      ctx.fillStyle = p.accent;
      ctx.fill();
    }
    ctx.save();
    ctx.translate(R.x, R.y);
    ctx.rotate(R.h * Math.PI / 180);
    ctx.strokeStyle = INK;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(14, 0);
    ctx.lineTo(26, 0);
    ctx.moveTo(21, -4);
    ctx.lineTo(26, 0);
    ctx.lineTo(21, 4);
    ctx.stroke();
    ctx.restore();
    ctx.beginPath();
    ctx.arc(R.x, R.y, Math.max(3, st.pen.width / 2 + 1.5), 0, Math.PI * 2);
    ctx.fillStyle = st.pen.down ? st.pen.color : PAPER;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.font = "12px Consolas, monospace";
    ctx.fillStyle = "#6b6074";
    ctx.textAlign = "left";
    ctx.fillText("x " + Math.round(R.x) + " · y " + Math.round(R.y) + " · heading " + Math.round(heading(R.h)) + "°", 12, 20);
    ctx.textAlign = "right";
    ctx.fillText("pen " + (st.pen.down ? "down" : "up") + " · " + st.pen.width + "px · speed " + st.speed, W - 12, 20);
  }

  function frame(t) {
    if (!st.last) st.last = t;
    const dt = Math.min((t - st.last) / 1000, 0.05);
    st.last = t;
    step(dt);
    if (!$("drawPage").hidden) draw();
    requestAnimationFrame(frame);
  }

  // ---------- running code ----------
  function finish(kind, error) {
    clearTimeout(st.watchdog);
    if (st.worker) st.worker.terminate();
    st.worker = null;
    st.running = false;
    st.action = null;
    if (kind === "error") {
      setStatus("오류 발생", "error");
      log(error || "코드 실행 오류", "error");
      errors.show(error || "코드 실행 오류");
    } else {
      setStatus("완성", "ok");
      log("그림을 다 그렸어요 · 선 " + Math.round(st.inked).toLocaleString() + "px, " + clock(st.time), "ok");
    }
    buttons();
    metrics();
    draw();
  }

  function stop(announce = true) {
    clearTimeout(st.watchdog);
    if (st.worker) st.worker.terminate();
    st.worker = null;
    st.running = false;
    st.action = null;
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
    const wipedOld = !$("drawKeep").checked && clearPaper();
    resetRobot();
    st.language = language;
    st.running = true;
    setStatus("그리는 중", "running");
    errors.clear();
    buttons();
    log({ python: "Python", ros2: "ROS 2", blocks: "블록" }[language] + " 그림 코드 실행을 시작합니다.");
    if (wipedOld) log("앞 그림은 지웠어요. 다 그린 뒤 '이전 그림'으로 되살릴 수 있어요. 이어 그리려면 '이전 그림 위에 이어 그리기'를 켜세요.");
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
      st.worker.postMessage({ type: "run", language, lab: "draw", code: source, blocks });
      st.watchdog = setTimeout(() => { if (st.running) { stop(false); setStatus("중지됨"); log(TIME_LIMIT + "초 제한으로 자동 중지했어요. 그린 데까지는 남아 있어요.", "error"); } }, TIME_LIMIT * 1000);
    } catch (err) {
      finish("error", err.message);
    }
  }

  // saves the drawing (paper and lines, without the grid and robot) as a PNG
  function savePicture() {
    if (st.inked <= 0) { log("아직 그린 선이 없어서 저장할 그림이 없어요.", "error"); return; }
    const out = document.createElement("canvas");
    out.width = paper.width;
    out.height = paper.height;
    const o = out.getContext("2d");
    o.fillStyle = PAPER;
    o.fillRect(0, 0, out.width, out.height);
    o.drawImage(paper, 0, 0);
    out.toBlob(blob => {
      if (!blob) return;
      const link = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: "roboscript-drawing.png" });
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      log("그림을 PNG로 저장했어요.", "ok");
    }, "image/png");
  }

  function lines() {
    const count = Math.max(1, codeEditor.value.split("\n").length);
    $("drawNums").replaceChildren(...Array.from({ length: count }, (_, i) => Object.assign(document.createElement("span"), { textContent: String(i + 1) })));
  }
  function resize() {
    const r = cv.getBoundingClientRect();
    if (!r.width) return;
    const d = devicePixelRatio || 1;
    cv.width = Math.round(r.width * d);
    cv.height = Math.round(r.height * d);
    draw();
  }

  $("drawRun").addEventListener("click", run);
  $("drawStop").addEventListener("click", () => stop(true));
  $("drawReset").addEventListener("click", () => {
    const wasRunning = st.running, hadInk = st.inked > 0;
    reset();
    log((wasRunning ? "실행을 멈췄어요. " : "") + "종이를 비우고 로봇을 가운데로 옮겼어요." + (hadInk ? " '이전 그림'으로 되살릴 수 있어요." : ""));
  });
  $("drawUndo").addEventListener("click", restorePicture);
  $("drawSave").addEventListener("click", savePicture);
  $("drawExample").addEventListener("click", loadExample);
  $("drawClear").addEventListener("click", () => { $("drawOutput").innerHTML = '<div class="log muted"><time>--:--</time><span>로그를 지웠어요.</span></div>'; });
  codeEditor.addEventListener("input", lines);
  codeEditor.addEventListener("scroll", () => { $("drawNums").scrollTop = codeEditor.scrollTop; });
  codeEditor.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); run(); }
    if (event.key === "Tab") { event.preventDefault(); const a = codeEditor.selectionStart, b = codeEditor.selectionEnd; codeEditor.setRangeText("    ", a, b, "end"); lines(); }
  });
  addEventListener("resize", resize);

  // ---------------- language and blocks editor ----------------
  const langSelect = $("drawLanguage");
  const blocksPanel = $("drawBlocksPanel");
  const editRow = $("drawEditRow");
  const workspace = $("drawBlocksWorkspace");
  const paletteEl = $("drawBlockPalette");
  const drafts = { python: "", ros2: "" };
  const FILES = { python: "drawing.py", ros2: "turtle_node.py", blocks: "drawing.blocks" };
  const pythonRows = Array.from(document.querySelectorAll("#drawApi .apirow"), row => [row.querySelector("code").textContent, row.querySelector("span").textContent]);
  const API_ROWS = {
    python: pythonRows,
    ros2: [
      ["create_publisher(Twist, \"/turtle1/cmd_vel\", 10)", "linear.x px/s · angular.z rad/s (양수=왼쪽)"],
      ["create_subscription(Pose, \"/turtle1/pose\", cb, 10)", "msg.x, msg.y (y축 위쪽), msg.theta"],
      ["create_client(SetPen, \"/turtle1/set_pen\")", "r, g, b (0~255), width, off (1=펜 올림)"],
      ["create_client(TeleportAbsolute, \"/turtle1/teleport_absolute\")", "x, y, theta로 순간 이동"],
      ["client.call_async(req)", "서비스 요청 보내기"],
      ["create_timer(period, cb)", "주기적으로 콜백 실행"],
      ["rclpy.shutdown()", "그리기 끝내기 (멈춘 채 3초면 자동 종료)"]
    ],
    blocks: [
      ["앞으로 · px", "그만큼 직진 (음수면 뒤로)"],
      ["왼쪽으로 돌기 · 오른쪽으로 돌기", "제자리에서 각도만큼 회전"],
      ["원 그리기 · 반지름", "왼쪽으로 돌며 한 바퀴"],
      ["위치로 이동 · x, y", "그 점까지 곧장 이동"],
      ["펜 올리기 · 펜 내리기", "선을 그릴지 말지"],
      ["펜 색 · 펜 굵기", "색과 굵기 바꾸기"],
      ["속도 · 반복 · 끝", "0~10 · 묶은 블록 반복"]
    ]
  };

  function updateLanguage() {
    if (st.language !== "blocks") drafts[st.language] = codeEditor.value;
    const next = langSelect.value;
    st.language = next;
    $("drawFilename").textContent = FILES[next];
    const isBlocks = next === "blocks";
    blocksPanel.hidden = !isBlocks;
    editRow.hidden = isBlocks;
    if (!isBlocks) { codeEditor.value = drafts[next] || ""; lines(); }
    document.querySelectorAll("#drawApi .apirow").forEach((row, i) => {
      const [code, desc] = API_ROWS[next][i] || ["", ""];
      row.querySelector("code").textContent = code;
      row.querySelector("span").textContent = desc;
      row.title = code + " — " + desc;
    });
  }

  const LIBRARY = {
    drawForward: { label: "앞으로", kind: "move", category: "move", inputs: [{ value: 100, unit: "px" }] },
    drawLeft: { label: "왼쪽으로 돌기", kind: "move", category: "move", inputs: [{ value: 90, unit: "°" }] },
    drawRight: { label: "오른쪽으로 돌기", kind: "move", category: "move", inputs: [{ value: 90, unit: "°" }] },
    drawCircle: { label: "원 그리기", kind: "move", category: "move", inputs: [{ pre: "반지름", value: 50, unit: "px" }] },
    drawGoto: { label: "위치로 이동", kind: "move", category: "move", inputs: [{ pre: "x", value: 450 }, { pre: "y", value: 270 }] },
    drawPenUp: { label: "펜 올리기", kind: "output", category: "pen", inputs: [] },
    drawPenDown: { label: "펜 내리기", kind: "output", category: "pen", inputs: [] },
    drawColor: { label: "펜 색", kind: "output", category: "pen", inputs: [{ options: COLORS.map(c => c[0]), value: 0 }] },
    drawWidth: { label: "펜 굵기", kind: "output", category: "pen", inputs: [{ value: 3, unit: "px" }] },
    repeat: { label: "반복", kind: "logic", category: "control", inputs: [{ value: 4, unit: "번" }] },
    end: { label: "끝", kind: "logic", category: "control", inputs: [] },
    drawSpeed: { label: "속도", kind: "control", category: "control", inputs: [{ value: 5, unit: "(0~10)" }] },
    wait: { label: "기다리기", kind: "control", category: "control", inputs: [{ value: 0.5, unit: "초" }] },
    log: { label: "로그 출력", kind: "output", category: "control", inputs: [{ value: "그림을 그립니다", text: true }] }
  };
  const OPENERS = ["repeat"];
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
      piece.style.marginLeft = depth * 22 + "px";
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
  const categoryButtons = Array.from(document.querySelectorAll("#drawBlockCategories .block-category"));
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
  $("drawClearBlocks").addEventListener("click", () => { workspace.querySelectorAll(".block-piece").forEach(piece => piece.remove()); refreshWorkspace(); });

  function blockCommands() {
    return Array.from(workspace.querySelectorAll(".block-piece"), piece => {
      const name = piece.dataset.name;
      const inputs = Array.from(piece.querySelectorAll("input, select"), input => input.value);
      if (["end", "drawPenUp", "drawPenDown"].includes(name)) return { name };
      if (name === "drawColor") return { name, value: (COLORS[Number(inputs[0])] || COLORS[6])[1] };
      if (name === "drawGoto") return { name, values: inputs.map(Number) };
      if (name === "wait") return { name, value: Number(inputs[0]) * 1000 };
      if (name === "log") return { name, value: inputs[0] };
      return { name, value: Number(inputs[0]) };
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

  langSelect.addEventListener("change", updateLanguage);
  renderPalette("move");
  refreshWorkspace();
  EditorTools.persist({ lab: "draw", editor: codeEditor, select: langSelect, workspace, drafts, addBlock: name => addPiece(name), refreshBlocks: refreshWorkspace, applyLanguage: updateLanguage });
  EditorTools.mobileRun($("drawExample").parentElement, $("drawRun"), $("drawStop"));
  EditorTools.lockWhileRunning($("drawStop"), [langSelect, $("drawExample")]);
  const errors = EditorTools.errorBox({ editor: codeEditor, nums: $("drawNums"), workspace, foot: $("drawExample").parentElement, select: langSelect, status: $("drawEditorStatus") });

  reset();
  lines();
  requestAnimationFrame(frame);
  window.drawLab = { show: () => { if (window.RobotSprite) window.RobotSprite.load(); requestAnimationFrame(resize); }, state, picture: () => paper };
})();
