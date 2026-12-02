// RoboScript robot arm lab: a planar 3-joint arm that picks up a box and places it in a target zone.
// World coordinates: origin on the floor below the base pivot, x to the right, y up, in px.
(() => {
  const W = 900, H = 540, ORIGIN_X = 450, FLOOR_Y = 500;
  const PIVOT_Y = 40;
  const LINKS = [200, 170, 60];
  const LIMITS = [[0, 180], [-160, 160], [-160, 160]];
  const REST = [90, -90, -90];
  const BOX = 30, ZONE_W = 90, GRAB_DIST = 22;
  const OBSTACLE = { x: 80, w: 44, h: 120 };
  const JOINT_SPEED = 90; // degrees per second at 1x
  const RAD = Math.PI / 180;

  const $ = id => document.getElementById(id);
  const cv = $("armWorld");
  if (!cv) return;
  const ctx = cv.getContext("2d");
  const codeEditor = $("armCode");

  const EXAMPLES = {
    python: [
      "# 상자를 집어서 장애물을 넘겨 목표 구역에 내려놓기",
      "bx, by = arm.box_position()",
      "tx, ty = arm.target_position()",
      "print(\"상자\", bx, by, \"목표\", tx, ty)",
      "",
      "arm.move_to(bx, by + 60)   # 상자 위로",
      "arm.move_to(bx, by)        # 내려가기",
      "arm.grab()",
      "arm.move_to(bx, 190)       # 들어 올리기",
      "arm.move_to(tx, 190)       # 장애물 넘기",
      "arm.move_to(tx, by + 10)   # 내려놓을 높이",
      "arm.release()",
      "print(\"완료:\", arm.done())"
    ].join("\n"),
    ros2: [
      "import rclpy",
      "from rclpy.node import Node",
      "from std_msgs.msg import Bool",
      "from geometry_msgs.msg import Point",
      "from arm_interfaces.srv import MoveTo",
      "",
      "",
      "class PickAndPlace(Node):",
      "    def __init__(self):",
      "        super().__init__(\"pick_and_place\")",
      "        self.gripper = self.create_publisher(Bool, \"/arm/gripper\", 10)",
      "        self.move_cli = self.create_client(MoveTo, \"/arm/move_to\")",
      "        self.create_subscription(Point, \"/arm/box\", self.on_box, 10)",
      "        self.create_subscription(Point, \"/arm/target\", self.on_target, 10)",
      "        self.create_timer(0.2, self.run_once)",
      "        self.box = None",
      "        self.target = None",
      "        self.started = False",
      "",
      "    def on_box(self, msg):",
      "        self.box = msg",
      "",
      "    def on_target(self, msg):",
      "        self.target = msg",
      "",
      "    def move_to(self, x, y):",
      "        req = MoveTo.Request()",
      "        req.x, req.y = float(x), float(y)",
      "        res = self.move_cli.call(req)",
      "        if not res.success:",
      "            self.get_logger().error(res.message)",
      "        return res.success",
      "",
      "    def grip(self, close):",
      "        self.gripper.publish(Bool(data=close))",
      "",
      "    def run_once(self):",
      "        if self.started or self.box is None or self.target is None:",
      "            return",
      "        self.started = True",
      "        bx, by, tx = self.box.x, self.box.y, self.target.x",
      "        self.move_to(bx, by + 60)",
      "        self.move_to(bx, by)",
      "        self.grip(True)",
      "        self.move_to(bx, 190)",
      "        self.move_to(tx, 190)",
      "        self.move_to(tx, by + 10)",
      "        self.grip(False)",
      "",
      "",
      "def main():",
      "    rclpy.init()",
      "    node = PickAndPlace()",
      "    rclpy.spin(node)",
      "    node.destroy_node()",
      "    rclpy.shutdown()",
      "",
      "",
      "main()"
    ].join("\n")
  };
  const BLOCK_EXAMPLE = [["armAboveBox", [60]], ["armAboveBox", [0]], ["armGrab", []], ["armLift", [190]], ["armAboveTarget", [175]], ["armAboveTarget", [10]], ["armRelease", []]];

  const st = {
    angles: REST.slice(),
    speed: 1,
    holding: false,
    gripOpen: true,
    box: { x: -220, y: BOX / 2, vy: 0, falling: false },
    boxStartX: -220,
    zoneX: 220,
    hits: 0,
    done: false,
    running: false,
    worker: null,
    watchdog: null,
    motion: null,
    releaseReply: null,
    servo: null,
    servoContact: false,
    travel: 0,
    language: "python",
    latestRun: null,
    time: 0,
    last: 0
  };
  let palette = null;

  function readPalette() {
    const css = getComputedStyle(document.documentElement);
    const v = name => css.getPropertyValue(name).trim();
    palette = { scene: v("--scene"), grid: v("--scene-grid"), line: v("--line"), surface: v("--surface"), text: v("--text"), muted: v("--muted"), lime: v("--lime"), cyan: v("--cyan"), accent: v("--accent-2") };
  }
  new MutationObserver(() => { readPalette(); draw(); }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  const sx = x => ORIGIN_X + x;
  const sy = y => FLOOR_Y - y;

  function forward(angles) {
    let x = 0, y = PIVOT_Y, heading = 0;
    const points = [{ x, y }];
    for (let i = 0; i < 3; i++) {
      heading += angles[i] * RAD;
      x += LINKS[i] * Math.cos(heading);
      y += LINKS[i] * Math.sin(heading);
      points.push({ x, y });
    }
    return { points, tip: points[3], tipAngle: heading / RAD };
  }

  const inObstacle = (x, y, margin = 0) => x > OBSTACLE.x - margin && x < OBSTACLE.x + OBSTACLE.w + margin && y < OBSTACLE.h + margin;

  function poseCollides(angles) {
    const { points, tip } = forward(angles);
    for (let i = 0; i < 3; i++) {
      const a = points[i], b = points[i + 1];
      for (let k = i === 0 ? 1 : 0; k <= 12; k++) {
        const x = a.x + (b.x - a.x) * k / 12, y = a.y + (b.y - a.y) * k / 12;
        if (y < 4 || inObstacle(x, y, 6)) return true;
      }
    }
    if (st.holding) {
      const half = BOX / 2;
      if (tip.y - half < 0) return true;
      for (const [dx, dy] of [[-half, -half], [half, -half], [-half, half], [half, half], [0, -half]]) {
        if (inObstacle(tip.x + dx, tip.y + dy)) return true;
      }
    }
    return false;
  }

  function normalize(deg) {
    let d = ((deg + 180) % 360 + 360) % 360 - 180;
    if (d === -180) d = 180;
    return d;
  }

  // Inverse kinematics for the gripper tip at (x, y) with an absolute tool angle (default -90 = pointing down).
  function solve(x, y, toolDeg) {
    const phi = toolDeg * RAD;
    const wx = x - LINKS[2] * Math.cos(phi), wy = y - LINKS[2] * Math.sin(phi) - PIVOT_Y;
    const c2 = (wx * wx + wy * wy - LINKS[0] ** 2 - LINKS[1] ** 2) / (2 * LINKS[0] * LINKS[1]);
    if (c2 < -1 || c2 > 1) throw new Error("닿을 수 없는 위치예요: (" + Math.round(x) + ", " + Math.round(y) + "). 팔 길이 안쪽으로 정해 주세요.");
    const options = [1, -1].map(sign => {
      const q2 = sign * Math.acos(c2);
      const q1 = Math.atan2(wy, wx) - Math.atan2(LINKS[1] * Math.sin(q2), LINKS[0] + LINKS[1] * Math.cos(q2));
      const q3 = phi - q1 - q2;
      return [normalize(q1 / RAD), normalize(q2 / RAD), normalize(q3 / RAD)];
    }).filter(withinLimits);
    if (!options.length) throw new Error("관절 범위 안에서 (" + Math.round(x) + ", " + Math.round(y) + ")에 닿는 자세가 없어요.");
    // prefer the elbow-up pose (elbow higher above the floor)
    options.sort((a, b) => forward(b).points[1].y - forward(a).points[1].y);
    return options[0];
  }

  const withinLimits = angles => angles.every((a, i) => a >= LIMITS[i][0] - 1e-6 && a <= LIMITS[i][1] + 1e-6);

  function log(text, type = "") {
    const out = $("armOutput");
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
    const el = $("armStatus");
    el.className = "state " + type;
    el.replaceChildren(document.createElement("i"), document.createTextNode(text));
    $("armEditorStatus").textContent = type === "running" ? "RUNNING" : type === "error" ? "ERROR" : "READY";
  }

  function metrics() {
    $("armAngles").textContent = st.angles.map(a => Math.round(a) + "°").join(" / ");
    $("armGrip").textContent = st.holding ? "상자 잡음" : st.gripOpen ? "열림" : "닫힘";
    $("armHits").replaceChildren(document.createTextNode(st.hits + " "), Object.assign(document.createElement("small"), { textContent: "회" }));
  }

  function buttons() {
    $("armRun").disabled = st.running;
    $("armStop").disabled = !st.running;
  }

  function randomize() {
    st.boxStartX = -(170 + Math.random() * 80);
    st.zoneX = 185 + Math.random() * 60;
  }

  function reset(newLayout = false) {
    if (st.running) stop(false);
    if (newLayout) randomize();
    st.box = { x: st.boxStartX, y: BOX / 2, vy: 0, falling: false };
    Object.assign(st, { angles: REST.slice(), holding: false, gripOpen: true, hits: 0, done: false, motion: null, servo: null, servoContact: false, travel: 0, releaseReply: null, time: 0 });
    setStatus("대기 중");
    metrics();
    draw();
  }

  function resolveMotion(result) {
    const motion = st.motion;
    st.motion = null;
    if (motion) motion.reply(result);
  }

  function startMove(target, reply) {
    if (st.motion) throw new Error("동작이 이미 실행 중이에요.");
    const clean = target.map(Number);
    if (clean.length !== 3 || !clean.every(Number.isFinite)) throw new Error("관절 각도 3개를 숫자로 주세요.");
    clean.forEach((a, i) => {
      if (a < LIMITS[i][0] || a > LIMITS[i][1]) throw new Error((i + 1) + "번 관절은 " + LIMITS[i][0] + "°~" + LIMITS[i][1] + "° 사이여야 해요. (받은 값 " + Math.round(a) + "°)");
    });
    const span = Math.max(...clean.map((a, i) => Math.abs(a - st.angles[i])));
    if (span < 0.01) { reply({ ok: true }); return; }
    st.motion = { from: st.angles.slice(), to: clean, t: 0, duration: span / JOINT_SPEED, reply };
  }

  function state() {
    const { tip } = forward(st.angles);
    const round = v => Math.round(v * 10) / 10;
    return {
      angles: st.angles.map(round),
      tip: [round(tip.x), round(tip.y)],
      box: [round(st.box.x), round(st.box.y)],
      target: [round(st.zoneX), 0],
      holding: st.holding,
      done: st.done
    };
  }

  function command(msg) {
    const reply = (result, error) => st.worker && st.worker.postMessage({ type: "result", id: msg.id, result, error });
    const args = msg.args || [];
    switch (msg.name) {
      case "arm_state": reply(state()); return;
      case "arm_move": startMove(args, r => reply(r, r && r.error)); return;
      case "arm_rotate": {
        const joint = Number(args[0]);
        if (![1, 2, 3].includes(joint)) throw new Error("rotate()의 관절 번호는 1, 2, 3 중 하나예요.");
        const next = st.angles.slice();
        next[joint - 1] += Number(args[1]);
        startMove(next, r => reply(r, r && r.error));
        return;
      }
      case "arm_move_to": {
        const [x, y, tool] = args.map(Number);
        if (![x, y, tool].every(Number.isFinite)) throw new Error("move_to()에는 숫자 좌표를 주세요.");
        startMove(solve(x, y, tool), r => reply(r, r && r.error));
        return;
      }
      case "arm_grab": {
        const { tip } = forward(st.angles);
        st.gripOpen = false;
        if (!st.holding && !st.box.falling && Math.hypot(tip.x - st.box.x, tip.y - st.box.y) <= GRAB_DIST) {
          st.holding = true;
          log("상자를 잡았어요.", "ok");
        } else if (!st.holding) {
          log("집게 근처에 상자가 없어요. 집게 끝을 상자 가운데로 옮겨 보세요.", "error");
        }
        metrics();
        reply(st.holding);
        return;
      }
      case "arm_release": {
        st.gripOpen = true;
        if (!st.holding) { metrics(); reply(false); return; }
        st.holding = false;
        st.box.falling = true;
        st.box.vy = 0;
        st.releaseReply = () => reply(true);
        metrics();
        return;
      }
      case "arm_servo": {
        if (st.motion || st.servo) throw new Error("동작이 이미 실행 중이에요.");
        const target = args.slice(0, 3).map(Number);
        const seconds = Number(args[3]);
        if (target.length !== 3 || !target.every(Number.isFinite) || !Number.isFinite(seconds)) throw new Error("관절 명령 값이 숫자가 아니에요.");
        target.forEach((a, i) => {
          if (a < LIMITS[i][0] - 0.01 || a > LIMITS[i][1] + 0.01) throw new Error((i + 1) + "번 관절은 " + LIMITS[i][0] + "°~" + LIMITS[i][1] + "° 사이여야 해요. (받은 값 " + Math.round(a) + "°)");
        });
        st.servo = { target, left: Math.max(0.01, Math.min(0.5, seconds)), reply: r => reply(r) };
        return;
      }
      case "arm_speed": {
        const v = Number(args[0]);
        if (!(v >= 0.25 && v <= 2)) throw new Error("속도는 0.25부터 2 사이여야 해요.");
        st.speed = v;
        reply(v);
        return;
      }
      default: throw new Error("알 수 없는 명령: " + msg.name);
    }
  }

  function settleBox() {
    st.box.falling = false;
    st.box.vy = 0;
    const onFloor = st.box.y <= BOX / 2 + 0.5;
    if (onFloor && Math.abs(st.box.x - st.zoneX) <= ZONE_W / 2 - BOX / 2) {
      if (!st.done) { st.done = true; log("상자를 목표 구역에 내려놓았어요.", "ok"); }
    } else {
      log(onFloor ? "목표 구역 밖에 내려놓았어요." : "상자가 장애물 위에 떨어졌어요.", "error");
    }
    const replyRelease = st.releaseReply;
    st.releaseReply = null;
    if (replyRelease) replyRelease();
  }

  function step(dt) {
    if (!st.running) return;
    st.time += dt;
    const m = st.motion;
    if (m) {
      m.t = Math.min(m.duration, m.t + dt * st.speed);
      const k = m.duration ? m.t / m.duration : 1;
      const ease = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
      const next = m.from.map((a, i) => a + (m.to[i] - a) * ease);
      if (poseCollides(next)) {
        st.hits += 1;
        log("충돌 감지 · 바닥이나 장애물에 닿아 멈췄어요.", "error");
        metrics();
        resolveMotion({ error: "충돌했어요. 바닥이나 장애물을 피해서 움직여 주세요." });
      } else {
        st.travel += next.reduce((sum, a, i) => sum + Math.abs(a - st.angles[i]), 0);
        st.angles = next;
        if (m.t >= m.duration) { st.angles = m.to.slice(); resolveMotion({ ok: true }); }
      }
      metrics();
    }
    const sv = st.servo;
    if (sv) {
      const e = Math.min(sv.left, dt * st.speed);
      sv.left -= e;
      const maxStep = JOINT_SPEED * e;
      const next = st.angles.map((a, i) => a + Math.max(-maxStep, Math.min(maxStep, sv.target[i] - a)));
      if (poseCollides(next)) {
        if (!st.servoContact) { st.servoContact = true; st.hits += 1; log("충돌 감지 · 바닥이나 장애물에 막혔어요.", "error"); }
      } else {
        st.servoContact = false;
        st.travel += next.reduce((sum, a, i) => sum + Math.abs(a - st.angles[i]), 0);
        st.angles = next;
      }
      metrics();
      if (sv.left <= 1e-4) { st.servo = null; sv.reply(state()); }
    }
    if (st.holding) {
      const { tip } = forward(st.angles);
      st.box.x = tip.x;
      st.box.y = tip.y;
    } else if (st.box.falling) {
      st.box.vy += 900 * dt;
      let floor = BOX / 2;
      if (st.box.x + BOX / 2 > OBSTACLE.x && st.box.x - BOX / 2 < OBSTACLE.x + OBSTACLE.w) floor = OBSTACLE.h + BOX / 2;
      st.box.y -= st.box.vy * dt;
      if (st.box.y <= floor) { st.box.y = floor; settleBox(); }
    }
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
  }

  function draw() {
    if (!palette) readPalette();
    const p = palette;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = p.scene;
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = p.grid;
    ctx.lineWidth = 1;
    for (let x = ORIGIN_X % 50; x < W; x += 50) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, FLOOR_Y); ctx.stroke(); }
    for (let y = FLOOR_Y; y > 0; y -= 50) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
    // floor and ruler
    ctx.fillStyle = p.surface;
    ctx.fillRect(0, FLOOR_Y, W, H - FLOOR_Y);
    ctx.strokeStyle = p.line;
    ctx.beginPath(); ctx.moveTo(0, FLOOR_Y); ctx.lineTo(W, FLOOR_Y); ctx.stroke();
    ctx.fillStyle = p.muted;
    ctx.font = "12px Consolas, monospace";
    ctx.textAlign = "center";
    for (let x = -400; x <= 400; x += 100) ctx.fillText(String(x), sx(x), FLOOR_Y + 22);
    // target zone
    ctx.fillStyle = p.cyan + "33";
    ctx.fillRect(sx(st.zoneX - ZONE_W / 2), FLOOR_Y - 6, ZONE_W, 6);
    ctx.strokeStyle = p.cyan;
    ctx.setLineDash([5, 5]);
    ctx.strokeRect(sx(st.zoneX - ZONE_W / 2), FLOOR_Y - 70, ZONE_W, 70);
    ctx.setLineDash([]);
    ctx.fillStyle = p.cyan;
    ctx.fillText("TARGET", sx(st.zoneX), FLOOR_Y - 78);
    // obstacle
    ctx.fillStyle = p.surface;
    ctx.strokeStyle = p.line;
    roundRect(sx(OBSTACLE.x), sy(OBSTACLE.h), OBSTACLE.w, OBSTACLE.h, 3);
    ctx.fill(); ctx.stroke();
    // box
    ctx.fillStyle = p.accent;
    roundRect(sx(st.box.x - BOX / 2), sy(st.box.y + BOX / 2), BOX, BOX, 4);
    ctx.fill();
    ctx.strokeStyle = p.scene;
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(sx(st.box.x - BOX / 2 + 6), sy(st.box.y)); ctx.lineTo(sx(st.box.x + BOX / 2 - 6), sy(st.box.y)); ctx.stroke();
    // base pedestal
    ctx.fillStyle = p.surface;
    ctx.strokeStyle = p.line;
    ctx.lineWidth = 1;
    roundRect(sx(-32), sy(PIVOT_Y - 4), 64, PIVOT_Y - 4, 6);
    ctx.fill(); ctx.stroke();
    // links
    const { points, tipAngle } = forward(st.angles);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    [16, 13, 9].forEach((width, i) => {
      ctx.strokeStyle = p.lime;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(sx(points[i].x), sy(points[i].y));
      ctx.lineTo(sx(points[i + 1].x), sy(points[i + 1].y));
      ctx.stroke();
    });
    // gripper fingers
    const tip = points[3];
    const heading = tipAngle * RAD;
    const spread = st.holding ? BOX / 2 + 2 : st.gripOpen ? 18 : 4;
    ctx.strokeStyle = p.cyan;
    ctx.lineWidth = 4;
    for (const side of [-1, 1]) {
      const nx = -Math.sin(heading) * side, ny = Math.cos(heading) * side;
      const bx = tip.x - Math.cos(heading) * 8 + nx * spread, by = tip.y - Math.sin(heading) * 8 + ny * spread;
      ctx.beginPath();
      ctx.moveTo(sx(tip.x - Math.cos(heading) * 8), sy(tip.y - Math.sin(heading) * 8));
      ctx.lineTo(sx(bx), sy(by));
      ctx.lineTo(sx(bx + Math.cos(heading) * 16), sy(by + Math.sin(heading) * 16));
      ctx.stroke();
    }
    // joints
    points.slice(0, 3).forEach((pt, i) => {
      ctx.fillStyle = p.accent;
      ctx.beginPath(); ctx.arc(sx(pt.x), sy(pt.y), i === 0 ? 10 : 8, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = p.scene;
      ctx.beginPath(); ctx.arc(sx(pt.x), sy(pt.y), 3, 0, Math.PI * 2); ctx.fill();
    });
    ctx.fillStyle = p.muted;
    ctx.textAlign = "left";
    ctx.fillText("tip (" + Math.round(tip.x) + ", " + Math.round(tip.y) + ")", 14, 22);
  }

  function frame(t) {
    if (!st.last) st.last = t;
    const dt = Math.min((t - st.last) / 1000, 0.05);
    st.last = t;
    step(dt);
    if (!$("armPage").hidden) draw();
    requestAnimationFrame(frame);
  }

  function finish(kind, error) {
    clearTimeout(st.watchdog);
    if (st.worker) st.worker.terminate();
    st.worker = null;
    st.running = false;
    st.motion = null;
    st.servo = null;
    if (kind === "error") {
      setStatus("오류 발생", "error");
      log(error || "코드 실행 오류", "error");
    } else if (st.done) {
      setStatus("미션 성공", "ok");
      log("미션 성공 · 상자를 목표 구역에 옮겼어요.", "ok");
    } else {
      setStatus("실행 완료");
      log("코드 실행이 끝났어요. 상자는 아직 목표 구역에 없어요.");
    }
    buttons();
    onRunFinished(kind, error);
  }

  function stop(announce = true) {
    clearTimeout(st.watchdog);
    if (st.worker) st.worker.terminate();
    st.worker = null;
    st.running = false;
    st.motion = null;
    st.servo = null;
    st.releaseReply = null;
    if (st.box.falling) { st.box.y = BOX / 2; st.box.falling = false; }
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
    buttons();
    log({ python: "Python", ros2: "ROS 2", blocks: "블록" }[language] + " 로봇팔 코드 실행을 시작합니다.");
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
      st.worker.postMessage({ type: "run", language, lab: "arm", code: source, blocks });
      st.watchdog = setTimeout(() => { if (st.running) { stop(false); setStatus("중지됨"); log("60초 제한으로 자동 중지했어요.", "error"); afterRun("timeout"); } }, 60000);
    } catch (err) {
      finish("error", err.message);
    }
  }

  function lines() {
    const count = Math.max(1, codeEditor.value.split("\n").length);
    $("armNums").replaceChildren(...Array.from({ length: count }, (_, i) => Object.assign(document.createElement("span"), { textContent: String(i + 1) })));
  }

  function resize() {
    const r = cv.getBoundingClientRect();
    if (!r.width) return;
    const d = devicePixelRatio || 1;
    cv.width = Math.round(r.width * d);
    cv.height = Math.round(r.height * d);
    ctx.setTransform(cv.width / W, 0, 0, cv.height / H, 0, 0);
    draw();
  }

  $("armRun").addEventListener("click", run);
  $("armStop").addEventListener("click", () => stop(true));
  $("armReset").addEventListener("click", () => { reset(true); st.latestRun = null; submitButton.disabled = true; log("상자와 목표 위치를 새로 배치했어요."); });
  $("armExample").addEventListener("click", loadExample);
  $("armClear").addEventListener("click", () => { $("armOutput").innerHTML = '<div class="log muted"><time>--:--</time><span>로그를 지웠어요.</span></div>'; });
  codeEditor.addEventListener("input", lines);
  codeEditor.addEventListener("scroll", () => { $("armNums").scrollTop = codeEditor.scrollTop; });
  codeEditor.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); run(); }
    if (event.key === "Tab") { event.preventDefault(); const a = codeEditor.selectionStart, b = codeEditor.selectionEnd; codeEditor.setRangeText("    ", a, b, "end"); lines(); }
  });
  addEventListener("resize", resize);


  // ---------------- language, blocks editor, leaderboard and AI tips ----------------
  const langSelect = $("armLanguage");
  const blocksPanel = $("armBlocksPanel");
  const editRow = $("armEditRow");
  const workspace = $("armBlocksWorkspace");
  const paletteEl = $("armBlockPalette");
  const drafts = { python: "", ros2: "" };
  const FILES = { python: "arm_mission.py", ros2: "arm_node.py", blocks: "arm_mission.blocks" };
  const pythonRows = Array.from(document.querySelectorAll("#armApi .apirow"), row => [row.querySelector("code").textContent, row.querySelector("span").textContent]);
  const API_ROWS = {
    python: pythonRows,
    ros2: [
      ["create_publisher(Float64MultiArray, \"/arm/joint_commands\", 10)", "관절 각도 명령 (라디안)"],
      ["create_publisher(Bool, \"/arm/gripper\", 10)", "집게 (True=집기)"],
      ["create_client(MoveTo, \"/arm/move_to\")", "좌표 이동 서비스"],
      ["MoveTo.Request() · x, y, angle", "요청 (각도는 라디안)"],
      ["create_subscription(JointState, \"/joint_states\", cb, 10)", "관절 각도 (라디안)"],
      ["create_subscription(Point, \"/arm/box\", cb, 10)", "상자 위치 (/arm/target, /arm/tip)"],
      ["rclpy.spin(node)", "상자를 옮기면 종료"]
    ],
    blocks: [
      ["상자 위로 · 높이(px)", "상자 중심 위로"],
      ["목표 구역 위로 · 높이(px)", "목표 위로"],
      ["그 자리에서 높이(px)", "위아래로만 이동"],
      ["좌표로 이동 · x, y", "집게 끝을 좌표로"],
      ["관절 각도 · 1, 2, 3(°)", "관절 직접 지정"],
      ["집기 / 놓기", "상자 잡기 · 내려놓기"],
      ["반복 · 끝 블록까지", "묶은 블록 반복"]
    ]
  };

  function updateLanguage() {
    if (st.language !== "blocks") drafts[st.language] = codeEditor.value;
    const next = langSelect.value;
    st.language = next;
    $("armFilename").textContent = FILES[next];
    const isBlocks = next === "blocks";
    blocksPanel.hidden = !isBlocks;
    editRow.hidden = isBlocks;
    if (!isBlocks) { codeEditor.value = drafts[next] || ""; lines(); }
    document.querySelectorAll("#armApi .apirow").forEach((row, i) => {
      const [code, desc] = API_ROWS[next][i] || ["", ""];
      row.querySelector("code").textContent = code;
      row.querySelector("span").textContent = desc;
      row.title = code + " — " + desc;
    });
  }

  const LIBRARY = {
    armAboveBox: { label: "상자 위로", kind: "move", category: "move", inputs: [{ value: 60, unit: "px 높이" }] },
    armAboveTarget: { label: "목표 구역 위로", kind: "move", category: "move", inputs: [{ value: 175, unit: "px 높이" }] },
    armLift: { label: "그 자리에서 높이", kind: "move", category: "move", inputs: [{ value: 190, unit: "px로" }] },
    armMoveTo: { label: "좌표로 이동", kind: "move", category: "move", inputs: [{ pre: "x", value: 0 }, { pre: "y", value: 180 }] },
    armJoints: { label: "관절 각도", kind: "move", category: "move", inputs: [{ pre: "1", value: 90 }, { pre: "2", value: -90 }, { pre: "3", value: -90, unit: "°" }] },
    armGrab: { label: "집기", kind: "sensor", category: "grip", inputs: [] },
    armRelease: { label: "놓기", kind: "sensor", category: "grip", inputs: [] },
    repeat: { label: "반복", kind: "logic", category: "control", inputs: [{ value: 2, unit: "번" }] },
    end: { label: "끝", kind: "logic", category: "control", inputs: [] },
    wait: { label: "기다리기", kind: "control", category: "control", inputs: [{ value: 1, unit: "초" }] },
    log: { label: "로그 출력", kind: "output", category: "output", inputs: [{ value: "상자를 옮깁니다", text: true }] }
  };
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
      const input = document.createElement("input");
      input.type = spec.text ? "text" : "number";
      input.value = values && values[i] !== undefined ? values[i] : spec.value;
      if (!spec.text) input.step = "any";
      input.setAttribute("aria-label", meta.label + " 값 " + (i + 1));
      piece.append(input);
      if (spec.unit) piece.append(Object.assign(document.createElement("span"), { className: "block-unit", textContent: spec.unit }));
    });
    const remove = Object.assign(document.createElement("button"), { type: "button", textContent: "×", title: "블록 제거" });
    remove.setAttribute("aria-label", "블록 제거");
    remove.onclick = () => { piece.remove(); refreshWorkspace(); };
    piece.append(remove);
    piece.addEventListener("dragstart", event => { dragged = piece; piece.classList.add("dragging"); event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", "existing"); });
    piece.addEventListener("dragend", () => { piece.classList.remove("dragging"); dragged = null; clearMarkers(); });
    return piece;
  }

  function refreshWorkspace() {
    const hint = workspace.querySelector(".block-drop-hint");
    hint.hidden = Boolean(workspace.querySelector(".block-piece"));
    let depth = 0;
    workspace.querySelectorAll(".block-piece").forEach(piece => {
      if (piece.dataset.name === "end") depth = Math.max(0, depth - 1);
      piece.style.marginLeft = depth * 22 + "px";
      if (piece.dataset.name === "repeat") depth++;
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
  const categoryButtons = Array.from(document.querySelectorAll("#armBlockCategories .block-category"));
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
  $("armClearBlocks").addEventListener("click", () => { workspace.querySelectorAll(".block-piece").forEach(piece => piece.remove()); refreshWorkspace(); });

  function blockCommands() {
    return Array.from(workspace.querySelectorAll(".block-piece"), piece => {
      const name = piece.dataset.name;
      const inputs = Array.from(piece.querySelectorAll("input"), input => input.value);
      if (name === "end" || name === "armGrab" || name === "armRelease") return { name };
      if (name === "repeat") return { name, value: Number(inputs[0]) };
      if (name === "wait") return { name, value: Number(inputs[0]) * 1000 };
      if (name === "log") return { name, value: inputs[0] };
      return { name, values: inputs.map(Number) };
    });
  }

  function loadExample() {
    if (st.language === "blocks") {
      workspace.querySelectorAll(".block-piece").forEach(piece => piece.remove());
      BLOCK_EXAMPLE.forEach(([name, values]) => addPiece(name, values));
    } else {
      codeEditor.value = EXAMPLES[st.language];
      drafts[st.language] = codeEditor.value;
      lines();
    }
    log("예제를 불러왔어요.");
  }

  // leaderboard (arm records only)
  const board = document.createElement("section");
  board.className = "leaderboard";
  board.innerHTML = '<div class="lb-head"><div><small>PLAYER RECORDS</small><b>로봇팔 리더보드</b></div><button id="armLbRefresh" type="button">새로고침</button></div><label class="lb-input" hidden>한 줄 메시지 <input id="armLbMessage" maxlength="80" placeholder="기록과 함께 남길 한 줄 (선택)" autocomplete="off"></label><button id="armLbSubmit" class="lb-submit" type="button" disabled hidden>실행 기록 제출</button><ol id="armLbList" class="lb-list"><li class="lb-empty">기록을 불러오는 중…</li></ol><div class="lb-history-head">내 최근 실행</div><ul id="armHistoryList" class="history-list"><li class="lb-empty">로그인하면 개인 기록을 확인할 수 있어요.</li></ul>';
  document.querySelector("#armPage .sim .console").insertAdjacentElement("afterend", board);
  const lbList = $("armLbList"), historyList = $("armHistoryList"), submitButton = $("armLbSubmit"), messageInput = $("armLbMessage");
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
    if (!entries.length) return emptyRow(historyList, "아직 제출한 로봇팔 기록이 없어요.");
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
      const response = await fetch(apiBase() + "/leaderboard?limit=5&lab=arm");
      if (!response.ok) throw new Error("API unavailable");
      renderBoard((await response.json()).entries || []);
    } catch (_) { emptyRow(lbList, "기록 서버에 연결할 수 없어요."); }
    if (!signedIn) return emptyRow(historyList, "개인 실행 기록을 보려면 로그인해 주세요.");
    try {
      const response = await fetch(apiBase() + "/runs?limit=5&lab=arm");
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
        body: JSON.stringify({ lab: "arm", message: messageInput.value.trim(), ...st.latestRun })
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
  $("armLbRefresh").addEventListener("click", refreshBoard);

  // AI tips after three failed runs in a row
  const hintBox = $("armHint"), hintBody = $("armHintBody"), hintMeta = $("armHintMeta"), hintLogin = $("armHintLogin");
  let failStreak = 0;
  let lastHintKey = "";
  $("armHintClose").addEventListener("click", () => { hintBox.hidden = true; });
  hintLogin.addEventListener("click", () => { if (typeof loginDialog !== "undefined") loginDialog.showModal(); });
  function showHint(state, text, meta = "") {
    hintBox.hidden = false;
    hintBox.dataset.state = state;
    hintBody.textContent = text;
    hintMeta.textContent = meta;
    hintLogin.hidden = state !== "login";
  }
  const signature = () => st.language + "|" + (st.language === "blocks" ? JSON.stringify(blockCommands()) : codeEditor.value);
  async function requestHint(kind, error) {
    if (!user()) { showHint("login", failStreak + "번 연속으로 상자를 옮기지 못했어요. 로그인하면 AI가 실패 원인과 고칠 방법을 알려 줘요."); lastHintKey = ""; return; }
    if (typeof aiHintsEnabled !== "undefined" && !aiHintsEnabled) return;
    showHint("loading", "AI가 마지막 실행을 살펴보고 있어요…", failStreak + "번 연속 실패");
    const s = state();
    const payload = {
      lab: "arm",
      language: st.language,
      code: st.language === "blocks" ? "" : codeEditor.value,
      blocks: st.language === "blocks" ? blockCommands() : [],
      failures: failStreak,
      outcome: { kind, error: error || "", collisions: st.hits, distancePx: Math.round(st.travel), seconds: Math.round(st.time * 10) / 10, logs: Array.from(document.querySelectorAll("#armOutput .log span"), span => span.textContent).slice(-30) },
      scene: { box: { x: s.box[0], y: s.box[1] }, target: { x: s.target[0], y: 0 }, arm: { angles: s.angles, tip: { x: s.tip[0], y: s.tip[1] }, holding: s.holding } }
    };
    try {
      const response = await fetch(apiBase() + "/hint", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "AI 조언을 받지 못했어요.");
      showHint("tip", data.tip, failStreak + "번 연속 실패 · AI가 코드와 실행 결과를 분석했어요");
    } catch (requestError) {
      lastHintKey = "";
      showHint("error", requestError.message || "AI 조언을 받지 못했어요.");
    }
  }
  function afterRun(kind, error) {
    if (kind === "done" && st.done) { failStreak = 0; lastHintKey = ""; hintBox.hidden = true; return; }
    failStreak += 1;
    if (failStreak < 3) return;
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

  randomize();
  reset(false);
  lines();
  requestAnimationFrame(frame);
  window.armLab = { show: () => { requestAnimationFrame(resize); refreshBoard(); }, state, solve, forward, poseCollides };
})();
