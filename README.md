# RoboScript

A browser-based 2D robot control simulator with a Render API and PostgreSQL leaderboard.

## Local development

Start the API in one terminal after configuring a PostgreSQL DATABASE_URL:

    npm install
    npm start

In another terminal, serve the static frontend:

    py -m http.server 8000

Open http://localhost:8000. The frontend talks to the local API at http://localhost:3001/api.

## Deployment

- Vercel serves index.html and the browser scripts as static files; no frontend build step is needed.
- Vercel rewrites /api/* requests to the Render web service.
- Render's render.yaml creates the Node API and PostgreSQL database in Singapore, both on the free plan.
- Pushes to main trigger deployments after the GitHub integrations are connected.

## Free-plan note

The Render free web service can spin down when idle. The free Postgres database expires 30 days after creation; it becomes inaccessible unless upgraded, and Render deletes it after the additional 14-day grace period. Export any leaderboard data you want to keep before expiration.

## Pages

- **Lab home** (default): a hero with a start button and one card per lab. All five labs are playable: the driving robot, the robot arm, the line tracer, the maze explorer, and the drawing robot.
- **Driving robot**: the original simulator, opened from the start button or its card.
- **Robot arm**: a 3-joint arm lab (`arm.js`), opened from its card.
- **Line tracer**: a two-wheel robot with floor sensors (`line.js`), opened from its card.
- **Maze explorer**: a robot that moves cell by cell through a random maze (`maze.js`), opened from its card.
- **Drawing robot**: a pen robot that leaves a line wherever it goes (`draw.js`), opened from its card.
- **My page** and **admin**, from the header.

Pages switch through `history.state`. Signing in from a lab returns to that lab after the OAuth round trip. Lab pages also get a hash (`/#drive`, `/#arm`, `/#line`, `/#maze`, `/#draw`), so a lab can be linked or bookmarked and reloading stays on it; the other pages keep the address at `/`.

`editor-tools.js` holds the editor helpers every lab shares:

- Code (per language), the chosen language, and the blocks are saved in `localStorage` (`roboscript-code-<lab>`) as you type and come back after a reload.
- **예제 불러오기** asks first when it would replace your own code or blocks. The code example goes in as one edit, so Ctrl+Z brings your code back.
- Each placed block has ↑ / ↓ buttons, so blocks can be reordered without drag and drop (touch screens).
- A run's error is shown right under the editor, with the failing line number (or the failing block) marked in red. Typing clears it; a language change or an example also puts the editor badge back to READY and closes the AI tip box.
- When the code panel is narrower than 620 px (most laptop screens and phones), the block editor stacks the palette above the workspace.
- While a run is going, the language picker and **예제 불러오기** are locked, so the editor always shows the program that is running.
- In ROS 2 mode, a publisher on a topic the simulator does not listen to gets a note (with the closest real topic name), and a node that is never spun gets a reminder to call `rclpy.spin(node)`.
- On narrow or touch screens, a **▶ 실행** / **■ 정지** button sits under the editor in place of the Ctrl+Enter hint and scrolls up to the simulation when a run starts.

## Robot arm lab

A 3D arm with three joints, programmed in Python, ROS 2, or blocks: a base that turns (j1), a shoulder (j2, 200 px link), and an elbow (j3, 170 px link). The wrist keeps the 60 px gripper pointing straight down, so moving between two spots turns the base instead of swinging the arm over the top. The mission is to pick up the box on the left, carry it over the wall behind the base, and set it down on the target pad on the right. **새로 배치** moves the box and the pad.

Coordinates follow ROS: px with the origin on the floor below the base, x to the right, y away from the viewer, and z up; the shoulder sits at z = 40. The scene is drawn with a small perspective renderer on the 2D canvas (no 3D library, so the CSP stays `script-src 'self'`); drag to orbit the camera, use the 기본 / 정면 / 옆 / 위 buttons under the scene to switch to a preset view, and double-click to return to the default view.

| Arm API | Result |
|---|---|
| `arm.move_to(x, y, z)` | Moves the gripper tip to (x, y, z) with inverse kinematics: the base turns toward the point and the shoulder/elbow take the elbow-up pose |
| `arm.move_joints(j1, j2, j3)` | Absolute angles in degrees: j1 base yaw from +x toward +y (-180–180), j2 shoulder above horizontal (-10–190), j3 elbow relative to the upper arm (-160–160) |
| `arm.rotate(joint, deg)` | Turns one joint (1–3) by `deg` |
| `arm.grab()` / `arm.release()` | Close the gripper (returns `True` if the box was within 22 px of the tip) / open it and let the box drop |
| `arm.box_position()` / `arm.target_position()` / `arm.position()` / `arm.angles()` | Box center (x, y, z), target pad center (x, y, 0), gripper tip, and joint angles as tuples |
| `arm.done()` / `arm.holding()` | Whether the box rests on the target pad / is in the gripper |
| `arm.set_speed(x)` / `arm.wait(ms)` / `arm.log(...)` | Speed 0.25–2×, pause, run log |

Joints move together with an eased motion. Touching the floor or the wall stops the move and counts a collision (`RuntimeError`); an unreachable point or out-of-range angle raises `ValueError`, so both can be handled with `try`/`except`.

| Arm ROS 2 API | Result |
|---|---|
| `create_publisher(Float64MultiArray, "/arm/joint_commands", 10)` | `data=[j1, j2, j3]` in radians; the joints follow at the arm's joint speed (a position controller, as in ros2_control). Blocked moves count one collision per contact without ending the run |
| `create_publisher(Bool, "/arm/gripper", 10)` | `Bool(data=True)` grabs, `False` releases (waits for the box to land) |
| `create_client(MoveTo, "/arm/move_to")` | `client.call(MoveTo.Request())` with `x`, `y`, and `z` moves the tip with inverse kinematics and returns `success` and `message`; `call_async()` returns a future |
| `create_subscription(JointState, "/joint_states", cb, 10)` | `name` (base, shoulder, elbow), `position` (radians), `velocity` |
| `create_subscription(Point, "/arm/box" \| "/arm/target" \| "/arm/tip", cb, 10)` | Box center, target pad center, gripper tip (x, y, z) |
| `rclpy.spin(node)` | Runs in 0.05 s steps and ends once the box rests in the target zone |

Arm blocks: 상자 위로 (height), 목표 구역 위로 (height), 그 자리에서 높이, 좌표로 이동 (x, y, z), 관절 (base, shoulder, elbow), 집기, 놓기, plus 반복/끝, 기다리기, and 로그 출력.

Arm runs have their own leaderboard (`lab=arm`), scored as `max(0, round(10,000 - joint_travel_deg × 2 - seconds × 15 - collisions × 1,500))`, and the same three-failure AI tips as the driving robot, with an arm-specific prompt.

## Line tracer lab

A top-down two-wheel robot (wheels 50 px apart) with five floor sensors 24 px ahead of its center, 13 px apart. Each sensor reads 0.0 on the white floor up to 1.0 over the middle of the 16 px black line. The mission is one full lap of a closed track; **새 트랙** draws a new random loop (a smooth polar curve, so it never crosses itself, with no turn tighter than a 70 px radius). Only distance followed along the line counts toward the lap, so shortcuts do not. Leaving the line by more than 40 px counts one 선 이탈. Wheel speeds are clamped to ±300 px/s and keep running between commands, like real motors.

Python mode (`line`):

| Command | Behavior |
| --- | --- |
| `line.drive(left, right, seconds=0.05)` | Sets both wheel speeds in px/s and runs that long (0.01–2 s). A faster left wheel turns right |
| `line.sensors()` | Five readings, left edge to right edge |
| `line.stop()` | Sets both wheels to 0 |
| `line.position()` | `(x, y, heading)` in screen coordinates; heading 0° points right, clockwise positive |
| `line.progress()` / `line.finished()` | Lap fraction 0–1 / whether the lap is complete |
| `time.sleep(sec)` / `line.wait(ms)` | Waits while the wheels keep their speed |

ROS 2 mode publishes `Twist` on `/cmd_vel` (`linear.x` px/s, `angular.z` rad/s, positive turns left; converted to wheel speeds with the 50 px wheel base) and subscribes to `Float32MultiArray` on `/line_sensors` (`msg.data`, left to right) and `Odometry` on `/odom` (y axis up). `rclpy.spin` runs in 0.05 s steps and ends after the lap.

Line blocks: 한 바퀴 돌 때까지 반복, 만약 [센서]가 선 위면 (reading ≥ 0.5) / 아니면 / 끝, 바퀴 속도 (left, right, seconds), 멈추기, plus 반복, 기다리기, and 로그 출력.

All three examples (a P controller in Python and ROS 2, a two-sensor bang-bang in blocks) finish a lap in about 12–16 s on random tracks. Line runs have their own leaderboard (`lab=line`), scored as a time trial: `max(0, round(10,000 - seconds × 120 - off_track × 1,000))`. AI tips use a line-specific prompt with the last sensor readings, lap progress, and distance from the line.

## Maze explorer lab

A random 16 × 9 maze of 50 px cells (lined up with the background grid), carved depth-first so there is exactly one path between any two cells. The robot starts in the top-left cell facing right and must reach the exit in the bottom-right cell; **새 미로** draws a new maze. It cannot see the maze: it has three distance sensors (left, front, right) that report px from the cell center to the first wall, so 25 means a wall right there and anything over 50 means that side is open. It moves one cell at a time (0.15 s) and turns 90° in place (0.1 s); moving into a wall counts one 벽 충돌 and leaves it where it was. Runs stop after 90 seconds.

Python mode (`maze`):

| Command | Behavior |
| --- | --- |
| `maze.forward(cells=1)` | Moves forward 1–20 cells, stopping at a wall; returns `False` if it bumped |
| `maze.turn_left()` / `maze.turn_right()` | Turns 90° in place |
| `maze.distances()` | `[left, front, right]` distances to the walls in px |
| `maze.wall_left()` / `wall_front()` / `wall_right()` | Whether that side is blocked |
| `maze.position()` | `(column, row, heading)`; heading 0 right, 90 down, 180 left, 270 up |
| `maze.goal()` / `maze.at_goal()` | The exit cell / whether the robot is there |
| `time.sleep(sec)` / `maze.wait(ms)` | Waits |

ROS 2 mode subscribes to `LaserScan` on `/scan` (`msg.ranges` is `[right, front, left]` in px, angles -90° to 90°) and `Odometry` on `/odom` (cell centers in px, y axis up). Each new `Twist` on `/cmd_vel` is one action: a nonzero `angular.z` turns 90° (positive = left), then a positive `linear.x` moves one cell. `rclpy.spin` runs in 0.05 s steps and ends at the exit.

Maze blocks: 출구에 도착할 때까지 반복, 만약 [왼쪽/앞/오른쪽]이 뚫려 있으면 / 아니면 / 끝, 앞으로 N칸, 왼쪽으로 돌기, 오른쪽으로 돌기, plus 반복, 기다리기, and 로그 출력.

All three examples use the right-hand rule and get out of every maze, usually in about 30 s (under 55 s in the worst case seen). Maze runs have their own leaderboard (`lab=maze`), scored as a time trial: `max(0, round(10,000 - seconds × 100 - bumps × 500))`. AI tips use a maze-specific prompt with the cell, heading, last sensor readings, and cells visited.

## Drawing robot lab

A free-drawing lab in the style of turtle graphics: the robot carries a pen and leaves a line wherever it moves while the pen is down. There is no mission, time trial, or leaderboard. The paper is the 900 × 540 canvas with a 50 px grid; the robot starts at (450, 270) facing right. `pen.color()` also takes common Korean color names such as "빨강" or "하늘색". **새 종이** clears the paper, **이전 그림 위에 이어 그리기** keeps the old lines for the next run, **이전 그림** brings back the last picture that a run or 새 종이 wiped (pressing it again swaps back), and **그림 저장** (refused while the paper is empty) downloads the lines on the paper (without the grid and robot) as a 1800 × 1080 PNG. Runs stop after 120 seconds; whatever was drawn stays.

Python mode (`pen`):

| Command | Behavior |
| --- | --- |
| `pen.forward(px)` / `pen.backward(px)` | Moves straight, drawing if the pen is down |
| `pen.left(deg)` / `pen.right(deg)` | Turns in place |
| `pen.goto(x, y)` | Moves straight to a point without changing heading (also accepts a tuple or `x=`, `y=`) |
| `pen.circle(radius, extent=360)` | Draws a circle or arc turning left (right with a negative radius), like turtle |
| `pen.up()` / `pen.down()` / `pen.is_down()` | Lifts or lowers the pen |
| `pen.color(c)` / `pen.width(px)` | Any CSS color (`"red"`, `"#ff8800"`) or `r, g, b` (0–255); width 1–40 px |
| `pen.speed(level)` | 1 (60 px/s, 90°/s) to 10 (600 px/s, 900°/s); 0 draws instantly. Default 5 |
| `pen.position()` / `pen.heading()` / `pen.clear()` | `(x, y, heading)` with heading clockwise from right / heading only / erases the paper |

ROS 2 mode follows turtlesim, in px with the y axis up: publish `Twist` on `/turtle1/cmd_vel` (`linear.x` px/s up to 600, `angular.z` rad/s up to 12, positive turns left; the last velocity keeps going), subscribe to `turtlesim/Pose` on `/turtle1/pose` (`x`, `y`, `theta`, velocities), and call the `SetPen` (`/turtle1/set_pen`: `r`, `g`, `b`, `width`, `off`) and `TeleportAbsolute` (`/turtle1/teleport_absolute`: `x`, `y`, `theta`; draws if the pen is on, as in turtlesim) services with `call` or `call_async`. `rclpy.spin` ends on `rclpy.shutdown()` or once the robot has stood still for 3 seconds after its first command.

Drawing blocks: 앞으로 (px, negative goes back), 왼쪽으로 돌기 / 오른쪽으로 돌기 (degrees), 원 그리기 (radius), 위치로 이동 (x, y), 펜 올리기 / 펜 내리기, 펜 색 (eight colors), 펜 굵기, 속도 (0–10), plus 반복 · 끝, 기다리기, and 로그 출력.

The examples draw a flower of 18 rotated squares with a circle (Python, about 23 s), a color-changing spiral (ROS 2, about 13 s), and a star with a circle (blocks, about 4 s).

## Robot control languages

- Python is selected by default; the menu lists Python, ROS 2, then block coding.
- ROS 2 mode works like a real `rclpy` node: publish `Twist` velocities to `/cmd_vel`, subscribe to `/scan` and `/odom`, and run timers with `rclpy.spin()`. It is a browser-side imitation of the ROS 2 API, not a native ROS 2 runtime.
- Python mode runs simple robot commands one after another (`robot.forward(px)`, `robot.turn(deg)`, ...). In block mode, drag command blocks from the themed palette into the workspace; drop them between blocks to build or reorder a command stack.
- The editors start empty; the **예제 불러오기** button loads the example for the selected language.

### Code modes (ROS 2 and Python)

Both code modes run the same Python subset inside a Web Worker (`control-worker.js`); nothing is passed to `eval`. `await` is accepted and ignored, and `import` lines are ignored. Python mode exposes `robot`; ROS 2 mode exposes `rclpy`, `Node`, and the message types instead, and `robot` is not available there.

- Statements: variables and tuple unpacking (`a, b = b, a`), `+=` and friends, `if`/`elif`/`else`, `while`, `for … in`, `break`/`continue`/`pass`, `def`/`async def` with defaults, `*args`, `**kwargs` and `return`, `lambda`, `class` with single inheritance and `super()`, `try`/`except`/`else`/`finally`, `raise`, `assert`, `del`, `global`
- Values: numbers, strings, `True`/`False`/`None`, lists, tuples, dicts, slices (`a[1:3]`, `a[::-1]`), list and dict comprehensions, f-strings, `str.format()` and `%` formatting
- Built-ins: `print`, `len`, `range`, `enumerate`, `zip`, `sorted`, `reversed`, `min`, `max`, `sum`, `abs`, `round`, `pow`, `int`, `float`, `str`, `bool`, `list`, `tuple`, `dict`, `isinstance`, `hasattr`, `getattr`, `setattr`, common string/list/dict methods, the standard exception classes, `math`, `time.sleep`, and `asyncio.sleep`
- Not supported: sets, `with`, generators/`yield`, decorators, multiple inheritance, and real module imports

| ROS 2 API | Result |
|---|---|
| `self.create_publisher(Twist, "/cmd_vel", 10)` | Publisher for velocity commands; `publish(Twist())` sets `linear.x` (px/s, ±150) and `angular.z` (rad/s, ±2.5, positive turns left as in ROS) |
| `self.create_subscription(LaserScan, "/scan", cb, 10)` | `msg.ranges` holds 5 distances in px ordered right to left (`angle_min` -72° to `angle_max` +72°); `ranges[2]` is straight ahead |
| `self.create_subscription(Odometry, "/odom", cb, 10)` | `msg.pose.pose.position` (y axis up: start (100, 80), battery (780, 440)) and `orientation` as a quaternion |
| `self.create_timer(period, cb)` | Calls `cb` every `period` seconds of simulated time (0.02 s or more) |
| `rclpy.spin(node)` / `rclpy.spin_once(node, timeout_sec=0.1)` | Runs subscriptions, timers, and motion in 0.05 s steps; `spin` ends when the robot reaches the battery or `rclpy.shutdown()` is called |
| `self.get_logger().info(...)` | Writes to the run log |

The robot keeps driving at the last published velocity. In ROS 2 mode a wall stops the robot without ending the run (each new contact counts as a collision); in Python mode a collision stops the command with an error.

| Python API | Result |
|---|---|
| `robot.forward(px)` / `robot.turn(deg)` | Move or turn in place (negative values go backward or left) |
| `robot.scan()` | Distances in px for `[left, front-left, front, front-right, right]`, up to 250 px |
| `robot.at_goal()` | `True` once the robot reaches the battery |
| `robot.wait(ms)` / `robot.set_speed(x)` / `robot.log(...)` | Pause, set speed 0.25–2×, write to the run log |

Runs stop after 200,000 interpreter steps or 60 seconds, so an endless loop can't hang the page.

### Logic blocks

- **만약 [direction] 거리가 [N]px보다 가까우면** runs the blocks below it when that sensor reads closer than N px; an optional **아니면** block starts the other branch.
- **반복 [N]번** and **목표까지 반복** repeat the blocks below them; the goal loop stops after 200 rounds.
- Every 만약 or 반복 block needs a matching **끝** block. The workspace indents grouped blocks.

## Robot character

The simulator draws a small walking tin-can robot from a transparent sprite atlas. Its four rows show front, back, left, and right views. Each row starts with an upright idle pose followed by four walk-cycle frames. The canvas blends between idle and walking poses and between neighboring direction views while the robot moves or turns. The line tracer and maze labs draw the same character through `window.RobotSprite` (defined in `app.js`); the line tracer adds its sensor bar on top.

### Character concept

![Compact metallic tin-can robot concept](assets/tin-can-robot-concept.png)

### Four-direction walk cycle

![Tin-can robot four-direction idle and walk-cycle sprite sheet](assets/robot-walk-cycle.png)

### Goal marker

![Metallic battery goal marker matching the robot palette](assets/battery-goal.png)

## AI coaching tips

After a failed run (an error, a run that ends away from the battery, or the 60-second limit), a box under the code editor offers **AI 조언 받기**, which asks the API for a short coaching tip on request. After three failed runs in a row the page asks for a tip on its own. A success resets the streak, and the same code is not analyzed twice.

- `POST /api/hint` (`hint.js`) sends the code or blocks, the run log, the stopping position, and the wall layout to the Gemini API through the official `@google/genai` SDK. The default model is `gemini-3.5-flash-lite`; set `GEMINI_MODEL` to change it. The prompt asks for the likely cause and a direction to fix it in Korean, without handing over a full solution.
- Set `GEMINI_API_KEY` (from Google AI Studio) on the Render service to turn it on. Without it, `/api/auth/me` reports `aiHints: false` and the page shows nothing.
- Gemini rejects calls from the Render server's region (Singapore) with `User location is not supported`, so production relays the call through `api/gemini.js`, a Vercel function pinned to `iad1` (US East). Render sends the prompt with a shared secret header; the function checks it, calls Gemini with its own key, and returns only the text. Setup is one value: put the same `GEMINI_API_KEY` on Vercel (Production) as on Render, then redeploy Vercel.
  - On Render (where the platform sets `RENDER=true`) the server uses `https://robot-sim-psi.vercel.app/api/gemini.js` by default; the legacy `builds` config keeps the `.js` in the function path. Override it with `HINT_PROXY_URL`.
  - The shared secret is an HMAC derived from `GEMINI_API_KEY`, so both sides agree without another setting. Set `HINT_PROXY_SECRET` on both sides to use a separate secret instead.
  - Outside Render, the server calls Gemini directly with its own key (fine for local development).
- Signed-in users only. Limits: 3 tips per minute and 20 per day per user, 300 per day for the whole service (in-memory, reset at UTC midnight or on restart).
- Players' code and run logs are sent to the Gemini API for analysis. On the free tier, Google may use that content to improve its products; a paid key avoids that.

## Leaderboard score

Runs are stored with a `lab` column (`drive`, `arm`, `line`, or `maze`); each lab has its own leaderboard and the driving robot's history shows only driving runs. Only successful runs can appear on a leaderboard. The driving robot's score is `max(0, round(10,000 - distance_px × 1.2 - scored_time_seconds × 10 - collisions × 1,500))`. While the robot is moving or turning, `scored_time` accumulates elapsed time multiplied by the current simulation speed. This normalizes the playback-speed control: the same route at 0.5× or 2× receives the same time component. Wait and other non-motion time remains unscaled.

## Theme color palettes

The simulator uses one shared layout with two theme palettes. The theme switch changes semantic CSS variables, so the canvas, editor, blocks, dialogs, and controls stay consistent.

| Semantic token | Midnight Plum | Neon Porcelain | Used for |
|---|---:|---:|---|
| Semantic token | Midnight Plum | Neon Porcelain | Used for |
|---|---:|---:|---|
| --bg | #100d18 | #f6f1eb | Page background |
| --header | #13101b | #fffaf4 | Top navigation |
| --panel | #191521 | #fffdf9 | Main cards |
| --panel-top | #211a2b | #fffdf9 | Card highlights |
| --surface | #211a2b | #f0e8e0 | Inputs and controls |
| --line | #3b3047 | #ded2cb | Borders |
| --soft | #2a2234 | #eee6e0 | Soft dividers |
| --text | #f5eff8 | #28212d | Primary text |
| --muted | #b3a6b9 | #756b7b | Secondary text |
| --label | #a596b1 | #675a70 | Field labels |
| --lime (violet accent) | #a78bc8 | #76558f | Primary actions and movement/output blocks |
| --cyan | #54d8e8 | #216f82 | Sensors and status |
| --accent-2 | #d7b28e | #9b6089 | Control blocks and secondary accent |
| --buttontext | #191321 | #ffffff | Text on primary blocks |
| --scene | #09070e | #f1eaf5 | Robot simulation canvas |
| --scene-border | #392b44 | #d6c4df | Canvas boundary |
| --scene-grid | #2a2035 | #d9cce1 | Canvas and block workspace grid |
| --code-bg | #120f19 | #fffdf9 | Code editor background |
| --code-text | #e9dfed | #302638 | Code text |
| --metric-bg | #120f1988 | #eee6e088 | Metric panels |
| --tip-bg | #241b2b | #f1eaf5 | Tip callout |
| --tip-line | #4b3455 | #d4c4df | Tip border |
| --objective-bg | #1d1724 | #eee6e0 | Mission objective |

Block colors are semantic rather than hard-coded: movement and output use --lime, sensors use --cyan, and control blocks use --accent-2. The light theme therefore uses its own muted violet/teal/rose shades while preserving the same block categories.

## Sign-in and run records

The public leaderboard is visible without signing in. Submitting a run and viewing personal run history require an account sign-in. GitHub, Google, and Kakao sign-in use provider OAuth. On first sign-in, users choose a 2–24 character nickname; it can be changed later from My Page. The profile nickname is stored in PostgreSQL and applied to past and future run records. The API verifies a signed, HTTP-only session cookie and namespaces each account ID by provider. It stores the display name, selected language, and run metrics; control code is never sent to the server. Existing anonymous runs remain visible as legacy public leaderboard entries, but cannot be attributed to an account or shown in personal history.

The admin dashboard is restricted to the configured GitHub account. It indexes provider usernames on login and backfills account IDs from existing profiles and run history. Admin account withdrawal deletes that account's profile and run records and invalidates the current session; a later OAuth sign-in starts a fresh account.

Register one web OAuth application with each provider you want to enable. Follow the provider setup guides for [GitHub](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app), [Google](https://developers.google.com/identity/protocols/oauth2/web-server), and [Kakao](https://developers.kakao.com/docs/ko/kakaologin/common). Set these callback URLs:

- GitHub: https://robot-sim-psi.vercel.app/api/auth/callback/github
- Google: https://robot-sim-psi.vercel.app/api/auth/callback/google
- Kakao: https://robot-sim-psi.vercel.app/api/auth/callback/kakao

Set the provider credentials and a random session secret of at least 32 characters on the Render API service:

- GITHUB_CLIENT_ID
- GITHUB_CLIENT_SECRET
- GOOGLE_CLIENT_ID
- GOOGLE_CLIENT_SECRET
- KAKAO_REST_API_KEY (Kakao Developers REST API key)
- KAKAO_CLIENT_SECRET (optional unless enabled in Kakao Developers)
- SESSION_SECRET
- APP_ORIGIN=https://robot-sim-psi.vercel.app

For Kakao, enable Kakao Login and the profile/nickname consent items in Kakao Developers. Each provider button becomes available when its required credentials and SESSION_SECRET are configured. The public leaderboard remains readable when a provider is not configured.
