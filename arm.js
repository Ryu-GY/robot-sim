// RoboScript robot arm lab: a 3D arm (base yaw, shoulder, elbow; the wrist keeps the gripper pointing down)
// that picks up a box and places it on a target pad. World coordinates follow ROS: origin on the floor
// below the base, x to the right, y away from the viewer, z up, in px.
(() => {
  const W = 900, H = 540;
  const SHOULDER_Z = 40;
  const LINKS = [200, 170];
  const TOOL = 60;
  const LIMITS = [[-180, 180], [-10, 190], [-160, 160]];
  const REST = [90, 90, -90];
  const BOX = 30, PAD = 90, GRAB_DIST = 22;
  const WALL = { x0: -22, x1: 22, y0: 120, y1: 280, h: 120 };
  const JOINT_SPEED = 90; // degrees per second at 1x
  const RAD = Math.PI / 180;

  const $ = id => document.getElementById(id);
  const cv = $("armWorld");
  if (!cv) return;
  const ctx = cv.getContext("2d");
  const codeEditor = $("armCode");

  const EXAMPLES = {
    python: [
      "# 상자를 집어서 벽을 넘겨 목표 패드에 내려놓기 (z는 높이)",
      "bx, by, bz = arm.box_position()",
      "tx, ty, tz = arm.target_position()",
      "print(\"상자\", bx, by, bz, \"목표\", tx, ty)",
      "",
      "arm.move_to(bx, by, bz + 60)   # 상자 위로",
      "arm.move_to(bx, by, bz)        # 내려가기",
      "arm.grab()",
      "arm.move_to(bx, by, 190)       # 들어 올리기",
      "arm.move_to(tx, ty, 190)       # 받침대를 돌려 벽 넘기",
      "arm.move_to(tx, ty, bz + 10)   # 내려놓을 높이",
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
      "    def move_to(self, x, y, z):",
      "        req = MoveTo.Request()",
      "        req.x, req.y, req.z = float(x), float(y), float(z)",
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
      "        b, t = self.box, self.target",
      "        self.move_to(b.x, b.y, b.z + 60)",
      "        self.move_to(b.x, b.y, b.z)",
      "        self.grip(True)",
      "        self.move_to(b.x, b.y, 190)",
      "        self.move_to(t.x, t.y, 190)",
      "        self.move_to(t.x, t.y, b.z + 10)",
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
    box: { x: -190, y: 110, z: BOX / 2, vz: 0, falling: false },
    boxStart: { x: -190, y: 110 },
    target: { x: 200, y: 115 },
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

  // forward kinematics: points for base top, shoulder, elbow, wrist and gripper tip
  function forward(angles) {
    const [yaw, shoulder, elbow] = angles.map(a => a * RAD);
    const er = LINKS[0] * Math.cos(shoulder), ez = SHOULDER_Z + LINKS[0] * Math.sin(shoulder);
    const wr = er + LINKS[1] * Math.cos(shoulder + elbow), wz = ez + LINKS[1] * Math.sin(shoulder + elbow);
    const at = (r, z) => ({ x: r * Math.cos(yaw), y: r * Math.sin(yaw), z });
    const points = [at(0, SHOULDER_Z), at(er, ez), at(wr, wz), at(wr, wz - TOOL)];
    return { points, tip: points[3], wrist: points[2] };
  }

  const inWall = (x, y, z, margin = 0) => x > WALL.x0 - margin && x < WALL.x1 + margin && y > WALL.y0 - margin && y < WALL.y1 + margin && z < WALL.h + margin;

  function poseCollides(angles) {
    const { points, tip } = forward(angles);
    for (let i = 0; i < 3; i++) {
      const a = points[i], b = points[i + 1];
      for (let k = i === 0 ? 1 : 0; k <= 12; k++) {
        const t = k / 12;
        const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t, z = a.z + (b.z - a.z) * t;
        if (z < 4 || inWall(x, y, z, 6)) return true;
      }
    }
    if (st.holding) {
      const half = BOX / 2;
      if (tip.z - half < 0) return true;
      if (tip.x + half > WALL.x0 && tip.x - half < WALL.x1 && tip.y + half > WALL.y0 && tip.y - half < WALL.y1 && tip.z - half < WALL.h) return true;
    }
    return false;
  }

  function normalize(deg) {
    let d = ((deg + 180) % 360 + 360) % 360 - 180;
    if (d === -180) d = 180;
    return d;
  }

  // Inverse kinematics for the gripper tip at (x, y, z); the base turns toward the point and the
  // shoulder/elbow solve a planar two-link problem for the wrist, which sits TOOL px above the tip.
  function solve(x, y, z) {
    const r = Math.hypot(x, y);
    const yaw = r < 1e-6 ? st.angles[0] : Math.atan2(y, x) / RAD;
    const wz = z + TOOL - SHOULDER_Z;
    const c = (r * r + wz * wz - LINKS[0] ** 2 - LINKS[1] ** 2) / (2 * LINKS[0] * LINKS[1]);
    if (c < -1 || c > 1) throw new Error("닿을 수 없는 위치예요: (" + Math.round(x) + ", " + Math.round(y) + ", " + Math.round(z) + "). 받침대에서 너무 멀거나 가까워요.");
    const options = [1, -1].map(sign => {
      const elbow = sign * Math.acos(c);
      const shoulder = Math.atan2(wz, r) - Math.atan2(LINKS[1] * Math.sin(elbow), LINKS[0] + LINKS[1] * Math.cos(elbow));
      return [normalize(yaw), shoulder / RAD, elbow / RAD];
    }).filter(withinLimits);
    if (!options.length) throw new Error("관절 범위 안에서 (" + Math.round(x) + ", " + Math.round(y) + ", " + Math.round(z) + ")에 닿는 자세가 없어요.");
    options.sort((a, b) => forward(b).points[1].z - forward(a).points[1].z);
    return options[0];
  }

  const withinLimits = angles => angles.every((a, i) => a >= LIMITS[i][0] - 1e-6 && a <= LIMITS[i][1] + 1e-6);

  // ---------- camera: perspective view that can be orbited by dragging ----------
  const CAMERA_DEFAULT = { yaw: -0.55, pitch: 0.82 };
  const cam = { yaw: CAMERA_DEFAULT.yaw, pitch: CAMERA_DEFAULT.pitch, dist: 1150, focal: 1050, focusZ: 90, cx: W / 2, cy: 300 };
  function project(pt) {
    const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
    const x1 = pt.x * cy - pt.y * sy, y1 = pt.x * sy + pt.y * cy, z1 = pt.z - cam.focusZ;
    const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
    const depth = cam.dist + y1 * cp - z1 * sp;
    const up = y1 * sp + z1 * cp;
    const k = cam.focal / Math.max(depth, 60);
    return { x: cam.cx + x1 * k, y: cam.cy - up * k, depth, k };
  }
  function cameraPosition() {
    const yc = -cam.dist * Math.cos(cam.pitch);
    return { x: yc * Math.sin(cam.yaw), y: yc * Math.cos(cam.yaw), z: cam.focusZ + cam.dist * Math.sin(cam.pitch) };
  }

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
    const polar = (deg, radius) => ({ x: radius * Math.cos(deg * RAD), y: radius * Math.sin(deg * RAD) });
    st.boxStart = polar(140 + Math.random() * 25, 200 + Math.random() * 45);
    st.target = polar(15 + Math.random() * 25, 200 + Math.random() * 45);
  }

  function reset(newLayout = false) {
    if (st.running) stop(false);
    if (newLayout) randomize();
    st.box = { x: st.boxStart.x, y: st.boxStart.y, z: BOX / 2, vz: 0, falling: false };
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
      tip: [round(tip.x), round(tip.y), round(tip.z)],
      box: [round(st.box.x), round(st.box.y), round(st.box.z)],
      target: [round(st.target.x), round(st.target.y), 0],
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
        const [x, y, z] = args.map(Number);
        if (![x, y, z].every(Number.isFinite)) throw new Error("move_to()에는 숫자 좌표 x, y, z를 주세요.");
        startMove(solve(x, y, z), r => reply(r, r && r.error));
        return;
      }
      case "arm_grab": {
        const { tip } = forward(st.angles);
        st.gripOpen = false;
        if (!st.holding && !st.box.falling && Math.hypot(tip.x - st.box.x, tip.y - st.box.y, tip.z - st.box.z) <= GRAB_DIST) {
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
        st.box.vz = 0;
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
    st.box.vz = 0;
    const onFloor = st.box.z <= BOX / 2 + 0.5;
    const half = PAD / 2 - BOX / 2;
    if (onFloor && Math.abs(st.box.x - st.target.x) <= half && Math.abs(st.box.y - st.target.y) <= half) {
      if (!st.done) { st.done = true; log("상자를 목표 패드에 내려놓았어요.", "ok"); }
    } else {
      log(onFloor ? "목표 패드 밖에 내려놓았어요." : "상자가 벽 위에 떨어졌어요.", "error");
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
        log("충돌 감지 · 바닥이나 벽에 닿아 멈췄어요.", "error");
        metrics();
        resolveMotion({ error: "충돌했어요. 바닥이나 벽을 피해서 움직여 주세요." });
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
        if (!st.servoContact) { st.servoContact = true; st.hits += 1; log("충돌 감지 · 바닥이나 벽에 막혔어요.", "error"); }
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
      st.box.z = tip.z;
    } else if (st.box.falling) {
      st.box.vz += 900 * dt;
      const half = BOX / 2;
      const overWall = st.box.x + half > WALL.x0 && st.box.x - half < WALL.x1 && st.box.y + half > WALL.y0 && st.box.y - half < WALL.y1;
      const floor = overWall ? WALL.h + half : half;
      st.box.z -= st.box.vz * dt;
      if (st.box.z <= floor) { st.box.z = floor; settleBox(); }
    }
  }

  // ---------- rendering ----------
  function rgb(hex) {
    const h = (hex || "#888888").replace("#", "");
    const n = parseInt(h.length === 3 ? h.replace(/./g, ch => ch + ch) : h.slice(0, 6), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const shade = (hex, k, alpha = 1) => {
    const [r, g, b] = rgb(hex);
    const f = v => Math.max(0, Math.min(255, Math.round(v * k)));
    return "rgba(" + f(r) + "," + f(g) + "," + f(b) + "," + alpha + ")";
  };
  const LIGHT = (() => { const v = [-0.45, -0.55, 0.7]; const n = Math.hypot(...v); return v.map(c => c / n); })();

  function polygon(points, fill, stroke) {
    const pr = points.map(project);
    ctx.beginPath();
    pr.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1; ctx.stroke(); }
  }

  // visible faces of an axis-aligned box, as depth-sorted draw items
  function cuboid(items, x0, x1, y0, y1, z0, z1, color, edge) {
    const eye = cameraPosition();
    const faces = [
      { n: [0, 0, 1], c: [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]] },
      { n: [0, -1, 0], c: [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]] },
      { n: [0, 1, 0], c: [[x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]] },
      { n: [-1, 0, 0], c: [[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]] },
      { n: [1, 0, 0], c: [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]] }
    ];
    faces.forEach(face => {
      const pts = face.c.map(([x, y, z]) => ({ x, y, z }));
      const center = pts.reduce((acc, q) => ({ x: acc.x + q.x / 4, y: acc.y + q.y / 4, z: acc.z + q.z / 4 }), { x: 0, y: 0, z: 0 });
      const toEye = [eye.x - center.x, eye.y - center.y, eye.z - center.z];
      if (face.n[0] * toEye[0] + face.n[1] * toEye[1] + face.n[2] * toEye[2] <= 0) return;
      const light = 0.55 + 0.45 * Math.max(0, face.n[0] * LIGHT[0] + face.n[1] * LIGHT[1] + face.n[2] * LIGHT[2]);
      items.push({ depth: project(center).depth, draw: () => polygon(pts, shade(color, light), edge) });
    });
  }

  function floorShadow(x, y, radius, alpha) {
    const c = project({ x, y, z: 0 });
    const ex = project({ x: x + radius, y, z: 0 }), ey = project({ x, y: y + radius, z: 0 });
    ctx.fillStyle = "rgba(0,0,0," + alpha + ")";
    ctx.beginPath();
    ctx.ellipse(c.x, c.y, Math.max(2, Math.hypot(ex.x - c.x, ex.y - c.y)), Math.max(1, Math.hypot(ey.x - c.x, ey.y - c.y)), 0, 0, Math.PI * 2);
    ctx.fill();
  }

  function draw() {
    if (!palette) readPalette();
    const p = palette;
    ctx.setTransform(cv.width / W, 0, 0, cv.height / H, 0, 0);
    ctx.fillStyle = p.scene;
    ctx.fillRect(0, 0, W, H);
    // floor and grid
    polygon([{ x: -420, y: -260, z: 0 }, { x: 420, y: -260, z: 0 }, { x: 420, y: 420, z: 0 }, { x: -420, y: 420, z: 0 }], shade(p.surface, 0.9), null);
    ctx.lineWidth = 1;
    ctx.strokeStyle = p.grid;
    for (let v = -400; v <= 400; v += 50) {
      if (v <= 400 && v >= -250) { const a = project({ x: -400, y: v, z: 0 }), b = project({ x: 400, y: v, z: 0 }); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
      const a = project({ x: v, y: -250, z: 0 }), b = project({ x: v, y: 400, z: 0 }); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    // axes
    const o = project({ x: 0, y: 0, z: 0 });
    [[{ x: 130, y: 0, z: 0 }, "x", p.cyan], [{ x: 0, y: -130, z: 0 }, "-y", p.muted]].forEach(([end, label, color]) => {
      const e = project(end);
      ctx.strokeStyle = color; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(o.x, o.y); ctx.lineTo(e.x, e.y); ctx.stroke();
      ctx.fillStyle = color; ctx.font = "12px Consolas, monospace"; ctx.textAlign = "center";
      ctx.fillText(label, e.x + (e.x - o.x) * 0.12, e.y + (e.y - o.y) * 0.12 + 4);
    });
    // target pad
    const tp = PAD / 2;
    polygon([{ x: st.target.x - tp, y: st.target.y - tp, z: 0.5 }, { x: st.target.x + tp, y: st.target.y - tp, z: 0.5 }, { x: st.target.x + tp, y: st.target.y + tp, z: 0.5 }, { x: st.target.x - tp, y: st.target.y + tp, z: 0.5 }], shade(p.cyan, 1, 0.22), p.cyan);
    const label = project({ x: st.target.x, y: st.target.y, z: 70 });
    ctx.fillStyle = p.cyan; ctx.font = "12px Consolas, monospace"; ctx.textAlign = "center";
    ctx.fillText("TARGET", label.x, label.y);
    // shadows
    const { points, tip } = forward(st.angles);
    floorShadow(st.box.x, st.box.y, BOX * 0.8, 0.28);
    floorShadow(tip.x, tip.y, 14, 0.22);
    // solids and arm, depth-sorted
    const items = [];
    cuboid(items, WALL.x0, WALL.x1, WALL.y0, WALL.y1, 0, WALL.h, p.surface, p.line);
    cuboid(items, -30, 30, -30, 30, 0, SHOULDER_Z - 8, p.surface, p.line);
    const b = BOX / 2;
    cuboid(items, st.box.x - b, st.box.x + b, st.box.y - b, st.box.y + b, st.box.z - b, st.box.z + b, p.accent, shade(p.accent, 0.6));
    const widths = [18, 14, 9];
    for (let i = 0; i < 3; i++) {
      const a = points[i], c = points[i + 1];
      const pa = project(a), pc = project(c);
      items.push({
        depth: (pa.depth + pc.depth) / 2 - 1,
        draw: () => {
          const wdt = widths[i] * (pa.k + pc.k) / 2;
          ctx.lineCap = "round";
          ctx.strokeStyle = shade(p.lime, 0.55); ctx.lineWidth = wdt + 3;
          ctx.beginPath(); ctx.moveTo(pa.x, pa.y); ctx.lineTo(pc.x, pc.y); ctx.stroke();
          ctx.strokeStyle = i === 2 ? shade(p.lime, 0.85) : p.lime; ctx.lineWidth = wdt;
          ctx.beginPath(); ctx.moveTo(pa.x, pa.y); ctx.lineTo(pc.x, pc.y); ctx.stroke();
        }
      });
    }
    points.slice(0, 3).forEach((pt, i) => {
      const q = project(pt);
      items.push({ depth: q.depth - 2, draw: () => {
        ctx.fillStyle = p.accent; ctx.beginPath(); ctx.arc(q.x, q.y, (i === 0 ? 12 : 9) * q.k, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = p.scene; ctx.beginPath(); ctx.arc(q.x, q.y, 3.5 * q.k, 0, Math.PI * 2); ctx.fill();
      } });
    });
    // gripper fingers (spread across the arm plane)
    const yaw = st.angles[0] * RAD;
    const spread = st.holding ? BOX / 2 + 2 : st.gripOpen ? 18 : 4;
    const tx = -Math.sin(yaw), ty = Math.cos(yaw);
    [-1, 1].forEach(side => {
      const top = { x: tip.x + tx * spread * side, y: tip.y + ty * spread * side, z: tip.z + 18 };
      const bottom = { x: top.x, y: top.y, z: tip.z - 10 };
      const base = { x: tip.x, y: tip.y, z: tip.z + 22 };
      const pb = project(base), pt = project(top), pm = project(bottom);
      items.push({ depth: pm.depth - 3, draw: () => {
        ctx.strokeStyle = p.cyan; ctx.lineWidth = 4 * pm.k; ctx.lineCap = "round";
        ctx.beginPath(); ctx.moveTo(pb.x, pb.y); ctx.lineTo(pt.x, pt.y); ctx.lineTo(pm.x, pm.y); ctx.stroke();
      } });
    });
    items.sort((m, n) => n.depth - m.depth).forEach(item => item.draw());
    ctx.fillStyle = p.muted;
    ctx.textAlign = "left";
    ctx.font = "12px Consolas, monospace";
    ctx.fillText("tip (" + Math.round(tip.x) + ", " + Math.round(tip.y) + ", " + Math.round(tip.z) + ")", 14, 22);
    ctx.textAlign = "right";
    ctx.fillText("드래그: 시점 회전 · 더블클릭: 기본 시점", W - 14, 22);
  }

  // preset views with a short eased transition; dragging leaves the presets
  const VIEWS = { default: CAMERA_DEFAULT, front: { yaw: 0, pitch: 0.22 }, side: { yaw: -Math.PI / 2, pitch: 0.22 }, top: { yaw: 0, pitch: 1.5 } };
  const viewButtons = Array.from(document.querySelectorAll("#armPage .view-switch button"));
  let cameraTween = 0;
  function markView(name) { viewButtons.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.view === name))); }
  function setView(name) {
    const target = VIEWS[name];
    if (!target) return;
    markView(name);
    const from = { yaw: cam.yaw, pitch: cam.pitch };
    let dyaw = ((target.yaw - from.yaw) % (Math.PI * 2) + Math.PI * 3) % (Math.PI * 2) - Math.PI;
    const token = ++cameraTween;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { cam.yaw = from.yaw + dyaw; cam.pitch = target.pitch; draw(); return; }
    const start = performance.now();
    const animate = now => {
      if (token !== cameraTween) return;
      const k = Math.min(1, (now - start) / 380), e = 1 - (1 - k) ** 3;
      cam.yaw = from.yaw + dyaw * e;
      cam.pitch = from.pitch + (target.pitch - from.pitch) * e;
      draw();
      if (k < 1) requestAnimationFrame(animate);
    };
    requestAnimationFrame(animate);
  }
  viewButtons.forEach(button => button.addEventListener("click", () => setView(button.dataset.view)));

  // orbit the camera by dragging; touch drags only turn left/right so the page can still scroll
  let dragStart = null;
  cv.style.touchAction = "pan-y";
  cv.style.cursor = "grab";
  cv.addEventListener("pointerdown", event => { cameraTween++; markView(""); dragStart = { x: event.clientX, y: event.clientY, yaw: cam.yaw, pitch: cam.pitch, touch: event.pointerType === "touch" }; cv.setPointerCapture(event.pointerId); cv.style.cursor = "grabbing"; });
  cv.addEventListener("pointermove", event => {
    if (!dragStart) return;
    cam.yaw = dragStart.yaw - (event.clientX - dragStart.x) * 0.008;
    if (!dragStart.touch) cam.pitch = Math.max(0.12, Math.min(1.5, dragStart.pitch + (event.clientY - dragStart.y) * 0.006));
    draw();
  });
  const endDrag = () => { dragStart = null; cv.style.cursor = "grab"; };
  cv.addEventListener("pointerup", endDrag);
  cv.addEventListener("pointercancel", endDrag);
  cv.addEventListener("dblclick", () => setView("default"));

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
      errors.show(error || "코드 실행 오류");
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
    if (st.box.falling) { st.box.z = BOX / 2; st.box.falling = false; }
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
  $("armReset").addEventListener("click", () => { const wasRunning = st.running; reset(true); st.latestRun = null; submitButton.disabled = true; log((wasRunning ? "실행을 멈추고 " : "") + "상자와 목표 위치를 새로 배치했어요."); });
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
      ["MoveTo.Request() · x, y, z", "좌표 요청 (z는 높이)"],
      ["create_subscription(JointState, \"/joint_states\", cb, 10)", "받침대·어깨·팔꿈치 (라디안)"],
      ["create_subscription(Point, \"/arm/box\", cb, 10)", "상자 위치 (/arm/target, /arm/tip)"],
      ["rclpy.spin(node)", "상자를 옮기면 종료"]
    ],
    blocks: [
      ["상자 위로 · 높이(px)", "상자 중심 위로"],
      ["목표 구역 위로 · 높이(px)", "목표 위로"],
      ["그 자리에서 높이(px)", "위아래로만 이동"],
      ["좌표로 이동 · x, y, z", "집게 끝을 좌표로"],
      ["관절 각도 · 받침대, 어깨, 팔꿈치", "관절 직접 지정 (°)"],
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
    armMoveTo: { label: "좌표로 이동", kind: "move", category: "move", inputs: [{ pre: "x", value: 0 }, { pre: "y", value: 200 }, { pre: "z", value: 190 }] },
    armJoints: { label: "관절", kind: "move", category: "move", inputs: [{ pre: "받침대", value: 90 }, { pre: "어깨", value: 90 }, { pre: "팔꿈치", value: -90, unit: "°" }] },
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
    piece.append(EditorTools.moveButtons(piece, refreshWorkspace), remove);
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
    if (!signedIn) return emptyRow(historyList, "로그인하면 성공 기록을 리더보드에 올리고, 내 실행 기록도 여기서 볼 수 있어요.");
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
  function showHint(state, text, meta = "") {
    hintBox.hidden = false;
    hintBox.dataset.state = state;
    hintBody.textContent = text;
    hintMeta.textContent = meta;
    hintLogin.hidden = state !== "login" && state !== "offer";
    hintLogin.textContent = state === "offer" ? "AI 조언 받기" : "로그인";
  }
  const signature = () => st.language + "|" + (st.language === "blocks" ? JSON.stringify(blockCommands()) : codeEditor.value);
  async function requestHint(kind, error) {
    if (!user()) { showHint("login", (failStreak > 1 ? failStreak + "번 연속으로 " : "") + "상자를 옮기지 못했어요. 로그인하면 AI가 실패 원인과 고칠 방법을 알려 줘요."); lastHintKey = ""; return; }
    if (typeof aiHintsEnabled !== "undefined" && !aiHintsEnabled) return;
    showHint("loading", "AI가 마지막 실행을 살펴보고 있어요…", (failStreak > 1 ? failStreak + "번 연속 실패" : ""));
    const s = state();
    const payload = {
      lab: "arm",
      language: st.language,
      code: st.language === "blocks" ? "" : codeEditor.value,
      blocks: st.language === "blocks" ? blockCommands() : [],
      failures: failStreak,
      outcome: { kind, error: error || "", collisions: st.hits, distancePx: Math.round(st.travel), seconds: Math.round(st.time * 10) / 10, logs: Array.from(document.querySelectorAll("#armOutput .log span"), span => span.textContent).slice(-30) },
      scene: { box: { x: s.box[0], y: s.box[1], z: s.box[2] }, target: { x: s.target[0], y: s.target[1] }, arm: { angles: s.angles, tip: { x: s.tip[0], y: s.tip[1], z: s.tip[2] }, holding: s.holding } }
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
  EditorTools.persist({ lab: "arm", editor: codeEditor, select: langSelect, workspace, drafts, addBlock: name => addPiece(name), refreshBlocks: refreshWorkspace, applyLanguage: updateLanguage });
  EditorTools.mobileRun($("armExample").parentElement, $("armRun"), $("armStop"));
  EditorTools.lockWhileRunning($("armStop"), [langSelect, $("armExample")]);
  const errors = EditorTools.errorBox({ editor: codeEditor, nums: $("armNums"), workspace, foot: $("armExample").parentElement, select: langSelect, status: $("armEditorStatus"), hint: $("armHint") });

  randomize();
  reset(false);
  lines();
  requestAnimationFrame(frame);
  window.armLab = { show: () => { requestAnimationFrame(resize); refreshBoard(); }, state, solve, forward, poseCollides };
})();
