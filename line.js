// RoboScript line tracer lab: a two-wheel robot with five floor sensors follows a black line around
// a closed track. Screen coordinates: (0, 0) top-left, x right, y down, heading in radians clockwise.
(() => {
  const W = 900, H = 540, N = 480;
  const LINE_W = 16, WHEEL_BASE = 50, SENSOR_AHEAD = 24, SENSOR_GAP = 13, OFF_TRACK = 40, MAX_WHEEL = 300;

  const $ = id => document.getElementById(id);
  const cv = $("lineWorld");
  if (!cv) return;
  const ctx = cv.getContext("2d");
  const codeEditor = $("lineCode");

  const EXAMPLES = {
    python: [
      "# 선 따라 한 바퀴 돌기 (P 제어)",
      "BASE = 140   # 기본 속도 (px/s)",
      "KP = 70      # 오차만큼 얼마나 세게 꺾을지",
      "last = 0",
      "",
      "while not line.finished():",
      "    s = line.sensors()   # [왼쪽 끝, 왼쪽, 가운데, 오른쪽, 오른쪽 끝] 0.0~1.0",
      "    total = sum(s)",
      "    if total < 0.1:      # 선을 놓치면 마지막으로 본 쪽으로 돌기",
      "        if last > 0:",
      "            line.drive(110, -40)",
      "        else:",
      "            line.drive(-40, 110)",
      "        continue",
      "    error = (-2 * s[0] - s[1] + s[3] + 2 * s[4]) / total   # 음수 = 선이 왼쪽",
      "    last = error",
      "    line.drive(BASE + KP * error, BASE - KP * error)",
      "",
      "line.stop()",
      "print(\"완주! 진행률\", line.progress())"
    ].join("\n"),
    ros2: [
      "import rclpy",
      "from rclpy.node import Node",
      "from geometry_msgs.msg import Twist",
      "from std_msgs.msg import Float32MultiArray",
      "",
      "",
      "class LineFollower(Node):",
      "    def __init__(self):",
      "        super().__init__(\"line_follower\")",
      "        self.cmd = self.create_publisher(Twist, \"/cmd_vel\", 10)",
      "        self.create_subscription(Float32MultiArray, \"/line_sensors\", self.on_sensors, 10)",
      "        self.last_error = 0.0",
      "",
      "    def on_sensors(self, msg):",
      "        s = msg.data   # 왼쪽 끝 → 오른쪽 끝, 0.0~1.0",
      "        total = sum(s)",
      "        twist = Twist()",
      "        if total < 0.1:",
      "            # 선을 놓치면 마지막으로 본 쪽으로 제자리 회전 (양수 = 왼쪽)",
      "            twist.angular.z = -2.5 if self.last_error > 0 else 2.5",
      "        else:",
      "            error = (-2 * s[0] - s[1] + s[3] + 2 * s[4]) / total",
      "            self.last_error = error",
      "            twist.linear.x = 140.0",
      "            twist.angular.z = -2.4 * error",
      "        self.cmd.publish(twist)",
      "",
      "",
      "def main():",
      "    rclpy.init()",
      "    node = LineFollower()",
      "    rclpy.spin(node)",
      "    node.destroy_node()",
      "    rclpy.shutdown()",
      "",
      "",
      "main()"
    ].join("\n")
  };
  const BLOCK_EXAMPLE = [
    ["untilLap", []],
    ["lineIf", [1]], ["lineDrive", [30, 130, 0.05]],
    ["else", []],
    ["lineIf", [3]], ["lineDrive", [130, 30, 0.05]],
    ["else", []], ["lineDrive", [120, 120, 0.05]],
    ["end", []],
    ["end", []],
    ["end", []],
    ["lineStop", []]
  ];

  const st = {
    track: null,
    robot: { x: 0, y: 0, h: 0 },
    wheels: [0, 0],
    idx: 0,
    progress: 0,
    off: false,
    hits: 0,
    done: false,
    time: 0,
    travel: 0,
    trail: [],
    pending: null,
    running: false,
    worker: null,
    watchdog: null,
    language: "python",
    latestRun: null,
    last: 0
  };
  let palette = null;

  function readPalette() {
    const css = getComputedStyle(document.documentElement);
    const v = name => css.getPropertyValue(name).trim();
    palette = { scene: v("--scene"), grid: v("--scene-grid"), line: v("--line"), surface: v("--surface"), text: v("--text"), muted: v("--muted"), lime: v("--lime"), cyan: v("--cyan"), accent: v("--accent-2"), danger: v("--danger") };
  }
  new MutationObserver(() => { readPalette(); draw(); }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  // ---------- track: a random smooth closed loop (polar curve, so it never crosses itself) ----------
  function finishTrack(pts) {
    const cum = [0];
    for (let i = 1; i <= N; i++) cum.push(cum[i - 1] + Math.hypot(pts[i % N].x - pts[i - 1].x, pts[i % N].y - pts[i - 1].y));
    return { pts, cum, length: cum[N] };
  }
  function makeTrack() {
    for (let attempt = 0; attempt < 60; attempt++) {
      const a2 = 0.08 + Math.random() * 0.1, p2 = Math.random() * Math.PI * 2, a3 = 0.04 + Math.random() * 0.07, p3 = Math.random() * Math.PI * 2;
      const pts = [];
      for (let i = 0; i < N; i++) {
        const t = Math.PI / 2 + i / N * Math.PI * 2;
        const r = 1 + a2 * Math.sin(2 * t + p2) + a3 * Math.sin(3 * t + p3);
        pts.push({ x: 450 + 320 * r * Math.cos(t), y: 272 + 182 * r * Math.sin(t) });
      }
      if (pts.some(p => p.x < 50 || p.x > 850 || p.y < 45 || p.y > 495)) continue;
      let minR = Infinity;
      for (let i = 0; i < N; i++) {
        const a = pts[(i - 4 + N) % N], b = pts[i], c = pts[(i + 4) % N];
        const cross = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
        if (cross > 1e-9) minR = Math.min(minR, Math.hypot(b.x - a.x, b.y - a.y) * Math.hypot(c.x - b.x, c.y - b.y) * Math.hypot(a.x - c.x, a.y - c.y) / (2 * cross));
      }
      if (minR >= 70) return finishTrack(pts);
    }
    const pts = [];
    for (let i = 0; i < N; i++) { const t = Math.PI / 2 + i / N * Math.PI * 2; pts.push({ x: 450 + 320 * Math.cos(t), y: 272 + 182 * Math.sin(t) }); }
    return finishTrack(pts);
  }

  function segDist(px, py, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(px - a.x - dx * t, py - a.y - dy * t);
  }
  // nearest track segment; with `from` it only looks nearby so the robot cannot skip ahead across the loop
  function nearest(x, y, from = -1, span = 30) {
    let best = { i: 0, d: Infinity };
    const count = from < 0 ? N : span * 2 + 1;
    for (let k = 0; k < count; k++) {
      const i = from < 0 ? k : (from - span + k + N) % N;
      const d = segDist(x, y, st.track.pts[i], st.track.pts[(i + 1) % N]);
      if (d < best.d) best = { i, d };
    }
    return best;
  }

  function sensorPoints(robot = st.robot) {
    const fx = Math.cos(robot.h), fy = Math.sin(robot.h), lx = Math.sin(robot.h), ly = -Math.cos(robot.h);
    return [2, 1, 0, -1, -2].map(k => ({ x: robot.x + fx * SENSOR_AHEAD + lx * SENSOR_GAP * k, y: robot.y + fy * SENSOR_AHEAD + ly * SENSOR_GAP * k }));
  }
  // 0.0 on white floor, 1.0 fully on the black line, soft at the edges
  function sensors(robot = st.robot) {
    return sensorPoints(robot).map(p => Math.round(Math.max(0, Math.min(1, (LINE_W / 2 + 2 - nearest(p.x, p.y).d) / 4)) * 100) / 100);
  }

  function state() {
    const round = v => Math.round(v * 10) / 10;
    const deg = ((st.robot.h * 180 / Math.PI) % 360 + 540) % 360 - 180;
    return {
      sensors: sensors(),
      pose: [round(st.robot.x), round(st.robot.y), round(deg)],
      progress: Math.max(0, Math.min(1, Math.round(st.progress / st.track.length * 1000) / 1000)),
      done: st.done,
      wheels: st.wheels.slice(),
      offTrack: st.off
    };
  }

  // ---------- UI helpers ----------
  function log(text, type = "") {
    const out = $("lineOutput");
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
    const el = $("lineStatus");
    el.className = "state " + type;
    el.replaceChildren(document.createElement("i"), document.createTextNode(text));
    $("lineEditorStatus").textContent = type === "running" ? "RUNNING" : type === "error" ? "ERROR" : "READY";
  }
  function clock(seconds) {
    const m = Math.floor(seconds / 60), s = seconds - m * 60;
    return String(m).padStart(2, "0") + ":" + s.toFixed(1).padStart(4, "0");
  }
  function metrics() {
    $("lineProgress").textContent = Math.floor(Math.max(0, Math.min(1, st.progress / st.track.length)) * 100) + "%";
    $("lineTime").textContent = clock(st.time);
    $("lineHits").replaceChildren(document.createTextNode(st.hits + " "), Object.assign(document.createElement("small"), { textContent: "회" }));
  }
  function buttons() {
    $("lineRun").disabled = st.running;
    $("lineStop").disabled = !st.running;
  }

  function reset(newTrack = false) {
    if (st.running) stop(false);
    if (newTrack || !st.track) st.track = makeTrack();
    const a = st.track.pts[0], b = st.track.pts[3];
    st.robot = { x: a.x, y: a.y, h: Math.atan2(b.y - a.y, b.x - a.x) };
    Object.assign(st, { wheels: [0, 0], idx: 0, progress: 0, off: false, hits: 0, done: false, time: 0, travel: 0, trail: [], pending: null });
    setStatus("대기 중");
    metrics();
    draw();
  }

  // ---------- physics ----------
  function advance(seconds) {
    const sub = 0.005;
    for (let t = 0; t < seconds - 1e-9; t += sub) {
      const dt = Math.min(sub, seconds - t);
      const [l, r] = st.wheels, v = (l + r) / 2, w = (l - r) / WHEEL_BASE;
      const R = st.robot;
      R.h += w * dt;
      const nx = Math.max(15, Math.min(W - 15, R.x + Math.cos(R.h) * v * dt));
      const ny = Math.max(15, Math.min(H - 15, R.y + Math.sin(R.h) * v * dt));
      st.travel += Math.hypot(nx - R.x, ny - R.y);
      R.x = nx;
      R.y = ny;
      st.time += dt;
      const near = nearest(R.x, R.y, st.idx);
      if (near.d > OFF_TRACK) {
        if (!st.off) { st.off = true; st.hits += 1; log("선에서 벗어났어요. 선 근처로 돌아와야 진행률이 올라가요.", "error"); }
        continue;
      }
      if (st.off && near.d < 20) st.off = false;
      let delta = st.track.cum[near.i] - st.track.cum[st.idx];
      if (delta > st.track.length / 2) delta -= st.track.length;
      if (delta < -st.track.length / 2) delta += st.track.length;
      st.progress += delta;
      st.idx = near.i;
      if (!st.done && st.progress >= st.track.length - 4) { st.done = true; log("한 바퀴 완주! 기록 " + clock(st.time), "ok"); }
    }
    const tail = st.trail[st.trail.length - 1];
    if (!tail || Math.hypot(tail.x - st.robot.x, tail.y - st.robot.y) > 3) {
      st.trail.push({ x: st.robot.x, y: st.robot.y });
      if (st.trail.length > 900) st.trail.shift();
    }
  }

  function step(dt) {
    if (!st.running) return;
    advance(dt);
    metrics();
    const p = st.pending;
    if (p && st.time + 1e-6 >= p.until) { st.pending = null; p.reply(state()); }
  }

  function command(msg) {
    const reply = (result, error) => st.worker && st.worker.postMessage({ type: "result", id: msg.id, result, error });
    const args = msg.args || [];
    switch (msg.name) {
      case "line_state": reply(state()); return;
      case "line_drive": {
        if (st.pending) throw new Error("이미 달리는 중이에요.");
        const [l, r, seconds] = args.map(Number);
        if (![l, r, seconds].every(Number.isFinite)) throw new Error("drive()에는 숫자 바퀴 속도 두 개를 주세요.");
        if (seconds < 0.01 || seconds > 2) throw new Error("한 번에 달리는 시간은 0.01초~2초 사이여야 해요.");
        const clamp = v => Math.max(-MAX_WHEEL, Math.min(MAX_WHEEL, v));
        st.wheels = [clamp(l), clamp(r)];
        st.pending = { until: st.time + seconds, reply: r2 => reply(r2) };
        return;
      }
      case "line_stop": st.wheels = [0, 0]; reply(state()); return;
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
  function trackPath(from = 0, to = N) {
    ctx.beginPath();
    for (let i = from; i <= to; i++) {
      const q = st.track.pts[i % N];
      i === from ? ctx.moveTo(q.x, q.y) : ctx.lineTo(q.x, q.y);
    }
  }

  function draw() {
    if (!palette) readPalette();
    const p = palette;
    ctx.setTransform(cv.width / W, 0, 0, cv.height / H, 0, 0);
    ctx.fillStyle = p.scene;
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = p.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= W; x += 50) { ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, H); }
    for (let y = 0; y <= H; y += 50) { ctx.moveTo(0, y + 0.5); ctx.lineTo(W, y + 0.5); }
    ctx.stroke();
    // floor mat and the black line
    // a real line-tracer mat: light floor and a dark line in both themes
    const MAT = "#ece6ee", INK = "#1d1724";
    roundRect(24, 20, W - 48, H - 40, 18);
    ctx.fillStyle = MAT;
    ctx.fill();
    ctx.strokeStyle = p.line;
    ctx.stroke();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    trackPath();
    ctx.strokeStyle = INK;
    ctx.lineWidth = LINE_W;
    ctx.stroke();
    // part of the lap already done
    const doneIdx = st.track.cum.findIndex(c => c > Math.max(0, st.progress)) - 1;
    if (st.progress > 2) {
      trackPath(0, st.done ? N : Math.max(0, doneIdx));
      ctx.strokeStyle = p.lime;
      ctx.lineWidth = 4;
      ctx.stroke();
    }
    // start / finish bar across the line
    const a = st.track.pts[0], b = st.track.pts[3];
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    ctx.save();
    ctx.translate(a.x, a.y);
    ctx.rotate(ang);
    for (let k = -2; k < 2; k++) for (let j = 0; j < 2; j++) {
      ctx.fillStyle = (k + j) % 2 === 0 ? INK : MAT;
      ctx.fillRect(-4 + j * 4, k * 6, 4, 6);
    }
    ctx.restore();
    ctx.fillStyle = "#6b6074";
    ctx.font = "12px Consolas, monospace";
    ctx.textAlign = "center";
    ctx.fillText("START", a.x, a.y + 30);
    // trail
    if (st.trail.length > 1) {
      ctx.beginPath();
      st.trail.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
      ctx.strokeStyle = p.cyan;
      ctx.globalAlpha = 0.55;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    // robot
    const R = st.robot;
    const values = sensors();
    // same walking robot as the driving lab; the sensor bar is drawn on top so the dots stay visible
    const sprite = window.RobotSprite && window.RobotSprite.draw(ctx, R.x, R.y, R.h * 180 / Math.PI, st.running && (st.wheels[0] || st.wheels[1]), st.time, 0.85);
    ctx.save();
    ctx.translate(R.x, R.y);
    ctx.rotate(R.h);
    if (!sprite) {
      ctx.fillStyle = p.line;
      ctx.fillRect(-12, -24, 20, 7);
      ctx.fillRect(-12, 17, 20, 7);
      roundRect(-20, -17, 36, 34, 8);
      ctx.fillStyle = p.accent;
      ctx.fill();
      ctx.strokeStyle = p.scene;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = p.scene;
      ctx.fillRect(12, -3, 8, 6);
    }
    ctx.strokeStyle = p.muted;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(SENSOR_AHEAD, -SENSOR_GAP * 2 - 5);
    ctx.lineTo(SENSOR_AHEAD, SENSOR_GAP * 2 + 5);
    ctx.moveTo(14, 0);
    ctx.lineTo(SENSOR_AHEAD, 0);
    ctx.stroke();
    [2, 1, 0, -1, -2].forEach((k, i) => {
      ctx.beginPath();
      ctx.arc(SENSOR_AHEAD, -SENSOR_GAP * k, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = values[i] >= 0.5 ? p.lime : p.scene;
      ctx.fill();
      ctx.strokeStyle = p.lime;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    });
    ctx.restore();
    // readouts
    ctx.textAlign = "left";
    ctx.fillStyle = "#6b6074";
    ctx.font = "12px Consolas, monospace";
    ctx.fillText("sensors [" + values.map(v => v.toFixed(2)).join(", ") + "]", 38, 42);
    ctx.textAlign = "right";
    ctx.fillText("wheels L " + Math.round(st.wheels[0]) + " · R " + Math.round(st.wheels[1]) + " px/s", W - 38, 42);
  }

  function frame(t) {
    if (!st.last) st.last = t;
    const dt = Math.min((t - st.last) / 1000, 0.05);
    st.last = t;
    step(dt);
    if (!$("linePage").hidden) draw();
    requestAnimationFrame(frame);
  }

  // ---------- running code ----------
  function finish(kind, error) {
    clearTimeout(st.watchdog);
    if (st.worker) st.worker.terminate();
    st.worker = null;
    st.running = false;
    st.pending = null;
    st.wheels = [0, 0];
    if (kind === "error") {
      setStatus("오류 발생", "error");
      log(error || "코드 실행 오류", "error");
      errors.show(error || "코드 실행 오류");
    } else if (st.done) {
      setStatus("미션 성공", "ok");
      log("미션 성공 · " + clock(st.time) + " 만에 한 바퀴를 돌았어요.", "ok");
    } else {
      setStatus("실행 완료");
      log("코드 실행이 끝났어요. 아직 한 바퀴를 다 돌지 못했어요.");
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
    st.wheels = [0, 0];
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
    log({ python: "Python", ros2: "ROS 2", blocks: "블록" }[language] + " 라인 트레이서 코드 실행을 시작합니다.");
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
      st.worker.postMessage({ type: "run", language, lab: "line", code: source, blocks });
      st.watchdog = setTimeout(() => { if (st.running) { stop(false); setStatus("중지됨"); log("60초 제한으로 자동 중지했어요.", "error"); afterRun("timeout"); } }, 60000);
    } catch (err) {
      finish("error", err.message);
    }
  }

  function lines() {
    const count = Math.max(1, codeEditor.value.split("\n").length);
    $("lineNums").replaceChildren(...Array.from({ length: count }, (_, i) => Object.assign(document.createElement("span"), { textContent: String(i + 1) })));
  }
  function resize() {
    const r = cv.getBoundingClientRect();
    if (!r.width) return;
    const d = devicePixelRatio || 1;
    cv.width = Math.round(r.width * d);
    cv.height = Math.round(r.height * d);
    draw();
  }

  $("lineRun").addEventListener("click", run);
  $("lineStop").addEventListener("click", () => stop(true));
  $("lineReset").addEventListener("click", () => { const wasRunning = st.running; reset(true); st.latestRun = null; submitButton.disabled = true; log((wasRunning ? "실행을 멈추고 " : "") + "새 트랙을 만들었어요."); });
  $("lineExample").addEventListener("click", loadExample);
  $("lineClear").addEventListener("click", () => { $("lineOutput").innerHTML = '<div class="log muted"><time>--:--</time><span>로그를 지웠어요.</span></div>'; });
  codeEditor.addEventListener("input", lines);
  codeEditor.addEventListener("scroll", () => { $("lineNums").scrollTop = codeEditor.scrollTop; });
  codeEditor.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); run(); }
    if (event.key === "Tab") { event.preventDefault(); const a = codeEditor.selectionStart, b = codeEditor.selectionEnd; codeEditor.setRangeText("    ", a, b, "end"); lines(); }
  });
  addEventListener("resize", resize);

  // ---------------- language, blocks editor, leaderboard and AI tips ----------------
  const langSelect = $("lineLanguage");
  const blocksPanel = $("lineBlocksPanel");
  const editRow = $("lineEditRow");
  const workspace = $("lineBlocksWorkspace");
  const paletteEl = $("lineBlockPalette");
  const drafts = { python: "", ros2: "" };
  const FILES = { python: "line_mission.py", ros2: "line_node.py", blocks: "line_mission.blocks" };
  const SENSOR_NAMES = ["왼쪽 끝", "왼쪽", "가운데", "오른쪽", "오른쪽 끝"];
  const pythonRows = Array.from(document.querySelectorAll("#lineApi .apirow"), row => [row.querySelector("code").textContent, row.querySelector("span").textContent]);
  const API_ROWS = {
    python: pythonRows,
    ros2: [
      ["create_publisher(Twist, \"/cmd_vel\", 10)", "linear.x px/s · angular.z rad/s (양수=왼쪽)"],
      ["create_subscription(Float32MultiArray, \"/line_sensors\", cb, 10)", "바닥 센서 5개 (msg.data)"],
      ["msg.data[2]", "가운데 센서 0.0~1.0"],
      ["create_subscription(Odometry, \"/odom\", cb, 10)", "위치·방향 (y축 위쪽)"],
      ["create_timer(period, cb)", "주기적으로 콜백 실행"],
      ["self.get_logger().info(text)", "로그 출력"],
      ["rclpy.spin(node)", "한 바퀴 돌면 종료"]
    ],
    blocks: [
      ["한 바퀴 돌 때까지 반복 · 끝", "완주할 때까지 반복"],
      ["만약 [센서]가 선 위면 · 아니면 · 끝", "센서 값 0.5 이상이면 실행"],
      ["바퀴 속도 · 왼쪽, 오른쪽, 초", "그 속도로 잠깐 달리기"],
      ["멈추기", "두 바퀴 정지"],
      ["반복 · 끝 블록까지", "묶은 블록 반복"],
      ["기다리기 · 초", "속도를 유지한 채 대기"],
      ["로그 출력", "메시지 표시"]
    ]
  };

  function updateLanguage() {
    if (st.language !== "blocks") drafts[st.language] = codeEditor.value;
    const next = langSelect.value;
    st.language = next;
    $("lineFilename").textContent = FILES[next];
    const isBlocks = next === "blocks";
    blocksPanel.hidden = !isBlocks;
    editRow.hidden = isBlocks;
    if (!isBlocks) { codeEditor.value = drafts[next] || ""; lines(); }
    document.querySelectorAll("#lineApi .apirow").forEach((row, i) => {
      const [code, desc] = API_ROWS[next][i] || ["", ""];
      row.querySelector("code").textContent = code;
      row.querySelector("span").textContent = desc;
      row.title = code + " — " + desc;
    });
  }

  const LIBRARY = {
    lineDrive: { label: "바퀴 속도", kind: "move", category: "move", inputs: [{ pre: "왼쪽", value: 120 }, { pre: "오른쪽", value: 120 }, { value: 0.05, unit: "초" }] },
    lineStop: { label: "멈추기", kind: "move", category: "move", inputs: [] },
    lineIf: { label: "만약", kind: "logic", category: "sensor", inputs: [{ options: SENSOR_NAMES, value: 2, unit: "센서가 선 위면" }] },
    else: { label: "아니면", kind: "logic", category: "sensor", inputs: [] },
    untilLap: { label: "한 바퀴 돌 때까지 반복", kind: "logic", category: "control", inputs: [] },
    repeat: { label: "반복", kind: "logic", category: "control", inputs: [{ value: 10, unit: "번" }] },
    end: { label: "끝", kind: "logic", category: "control", inputs: [] },
    wait: { label: "기다리기", kind: "control", category: "control", inputs: [{ value: 0.5, unit: "초" }] },
    log: { label: "로그 출력", kind: "output", category: "output", inputs: [{ value: "선을 따라갑니다", text: true }] }
  };
  const OPENERS = ["lineIf", "untilLap", "repeat"];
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
  const categoryButtons = Array.from(document.querySelectorAll("#lineBlockCategories .block-category"));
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
  $("lineClearBlocks").addEventListener("click", () => { workspace.querySelectorAll(".block-piece").forEach(piece => piece.remove()); refreshWorkspace(); });

  function blockCommands() {
    return Array.from(workspace.querySelectorAll(".block-piece"), piece => {
      const name = piece.dataset.name;
      const inputs = Array.from(piece.querySelectorAll("input, select"), input => input.value);
      if (["end", "else", "untilLap", "lineStop"].includes(name)) return { name };
      if (name === "lineIf") return { name, sensor: Number(inputs[0]) };
      if (name === "repeat") return { name, value: Number(inputs[0]) };
      if (name === "wait") return { name, value: Number(inputs[0]) * 1000 };
      if (name === "log") return { name, value: inputs[0] };
      return { name, values: inputs.map(Number) };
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

  // leaderboard (line tracer records only)
  const board = document.createElement("section");
  board.className = "leaderboard";
  board.innerHTML = '<div class="lb-head"><div><small>PLAYER RECORDS</small><b>라인 트레이서 리더보드</b></div><button id="lineLbRefresh" type="button">새로고침</button></div><label class="lb-input" hidden>한 줄 메시지 <input id="lineLbMessage" maxlength="80" placeholder="기록과 함께 남길 한 줄 (선택)" autocomplete="off"></label><button id="lineLbSubmit" class="lb-submit" type="button" disabled hidden>실행 기록 제출</button><ol id="lineLbList" class="lb-list"><li class="lb-empty">기록을 불러오는 중…</li></ol><div class="lb-history-head">내 최근 실행</div><ul id="lineHistoryList" class="history-list"><li class="lb-empty">로그인하면 개인 기록을 확인할 수 있어요.</li></ul>';
  document.querySelector("#linePage .sim .console").insertAdjacentElement("afterend", board);
  const lbList = $("lineLbList"), historyList = $("lineHistoryList"), submitButton = $("lineLbSubmit"), messageInput = $("lineLbMessage");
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
    if (!entries.length) return emptyRow(historyList, "아직 제출한 라인 트레이서 기록이 없어요.");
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
      const response = await fetch(apiBase() + "/leaderboard?limit=5&lab=line");
      if (!response.ok) throw new Error("API unavailable");
      renderBoard((await response.json()).entries || []);
    } catch (_) { emptyRow(lbList, "기록 서버에 연결할 수 없어요."); }
    if (!signedIn) return emptyRow(historyList, "로그인하면 성공 기록을 리더보드에 올리고, 내 실행 기록도 여기서 볼 수 있어요.");
    try {
      const response = await fetch(apiBase() + "/runs?limit=5&lab=line");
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
        body: JSON.stringify({ lab: "line", message: messageInput.value.trim(), ...st.latestRun })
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
  $("lineLbRefresh").addEventListener("click", refreshBoard);

  // AI tips after three failed runs in a row
  const hintBox = $("lineHint"), hintBody = $("lineHintBody"), hintMeta = $("lineHintMeta"), hintLogin = $("lineHintLogin");
  let failStreak = 0;
  let lastHintKey = "";
  $("lineHintClose").addEventListener("click", () => { hintBox.hidden = true; });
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
    if (!user()) { showHint("login", (failStreak > 1 ? failStreak + "번 연속으로 " : "") + "한 바퀴를 돌지 못했어요. 로그인하면 AI가 실패 원인과 고칠 방법을 알려 줘요."); lastHintKey = ""; return; }
    if (typeof aiHintsEnabled !== "undefined" && !aiHintsEnabled) return;
    showHint("loading", "AI가 마지막 실행을 살펴보고 있어요…", (failStreak > 1 ? failStreak + "번 연속 실패" : ""));
    const s = state();
    const payload = {
      lab: "line",
      language: st.language,
      code: st.language === "blocks" ? "" : codeEditor.value,
      blocks: st.language === "blocks" ? blockCommands() : [],
      failures: failStreak,
      outcome: { kind, error: error || "", collisions: st.hits, distancePx: Math.round(st.travel), seconds: Math.round(st.time * 10) / 10, logs: Array.from(document.querySelectorAll("#lineOutput .log span"), span => span.textContent).slice(-30) },
      scene: {
        start: { x: st.track.pts[0].x, y: st.track.pts[0].y },
        robot: { x: s.pose[0], y: s.pose[1], angle: s.pose[2] },
        line: { progress: s.progress, sensors: s.sensors, length: Math.round(st.track.length), offTrack: s.offTrack, distanceToLine: Math.round(nearest(st.robot.x, st.robot.y).d) }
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
    if (kind === "done" && st.done) { failStreak = 0; lastHintKey = ""; hintBox.hidden = true; if (!user()) log("로그인하면 이 기록을 리더보드에 올릴 수 있어요."); return; }
    failStreak += 1;
    if (failStreak < 3) { offerHint(kind, error); return; }
    const key = signature();
    if (key === lastHintKey) return;
    lastHintKey = key;
    requestHint(kind === "done" ? "incomplete" : kind, error);
  }
  function onRunFinished(kind, error) {
    if (kind !== "error" && kind !== "timeout") {
      st.latestRun = { success: st.done, distancePx: Math.round(st.travel), durationMs: Math.round(st.time * 1000), collisions: st.hits, language: st.language };
      submitButton.disabled = false;
    }
    afterRun(kind, error);
  }

  langSelect.addEventListener("change", updateLanguage);
  renderPalette("move");
  refreshWorkspace();
  EditorTools.persist({ lab: "line", editor: codeEditor, select: langSelect, workspace, drafts, addBlock: name => addPiece(name), refreshBlocks: refreshWorkspace, applyLanguage: updateLanguage });
  EditorTools.mobileRun($("lineExample").parentElement, $("lineRun"), $("lineStop"));
  EditorTools.lockWhileRunning($("lineStop"), [langSelect, $("lineExample")]);
  const errors = EditorTools.errorBox({ editor: codeEditor, nums: $("lineNums"), workspace, foot: $("lineExample").parentElement, select: langSelect, status: $("lineEditorStatus"), hint: $("lineHint") });

  reset(true);
  lines();
  requestAnimationFrame(frame);
  window.lineLab = { show: () => { if (window.RobotSprite) window.RobotSprite.load(); requestAnimationFrame(resize); refreshBoard(); }, state, sensors, advance: seconds => advance(seconds), setWheels: (l, r) => { st.wheels = [l, r]; } };
})();
