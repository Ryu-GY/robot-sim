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

  const EXAMPLE = [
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
  ].join("\n");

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
    Object.assign(st, { angles: REST.slice(), holding: false, gripOpen: true, hits: 0, done: false, motion: null, releaseReply: null, time: 0 });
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
        st.angles = next;
        if (m.t >= m.duration) { st.angles = m.to.slice(); resolveMotion({ ok: true }); }
      }
      metrics();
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
  }

  function stop(announce = true) {
    clearTimeout(st.watchdog);
    if (st.worker) st.worker.terminate();
    st.worker = null;
    st.running = false;
    st.motion = null;
    st.releaseReply = null;
    if (st.box.falling) { st.box.y = BOX / 2; st.box.falling = false; }
    buttons();
    if (announce) { setStatus("중지됨"); log("실행을 중지했어요.", "error"); }
  }

  function run() {
    if (st.running) return;
    const source = codeEditor.value.trim();
    if (!source) { log("실행할 코드를 입력하거나 '예제 불러오기'를 눌러 주세요.", "error"); return; }
    reset(false);
    st.running = true;
    setStatus("실행 중", "running");
    buttons();
    log("로봇팔 코드 실행을 시작합니다.");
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
      st.worker.postMessage({ type: "run", language: "python", lab: "arm", code: source });
      st.watchdog = setTimeout(() => { if (st.running) { stop(false); setStatus("중지됨"); log("60초 제한으로 자동 중지했어요.", "error"); } }, 60000);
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
  $("armReset").addEventListener("click", () => { reset(true); log("상자와 목표 위치를 새로 배치했어요."); });
  $("armExample").addEventListener("click", () => { codeEditor.value = EXAMPLE; lines(); log("예제 코드를 불러왔어요."); });
  $("armClear").addEventListener("click", () => { $("armOutput").innerHTML = '<div class="log muted"><time>--:--</time><span>로그를 지웠어요.</span></div>'; });
  codeEditor.addEventListener("input", lines);
  codeEditor.addEventListener("scroll", () => { $("armNums").scrollTop = codeEditor.scrollTop; });
  codeEditor.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); run(); }
    if (event.key === "Tab") { event.preventDefault(); const a = codeEditor.selectionStart, b = codeEditor.selectionEnd; codeEditor.setRangeText("    ", a, b, "end"); lines(); }
  });
  addEventListener("resize", resize);

  randomize();
  reset(false);
  lines();
  requestAnimationFrame(frame);
  window.armLab = { show: () => requestAnimationFrame(resize), state, solve, forward, poseCollides };
})();
