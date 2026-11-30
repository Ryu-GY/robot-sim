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

## Robot control languages

- ROS 2 is selected by default. This is a browser-side ROS-style adapter for the simulator's robot API; it does not start a native ROS 2 / `rclpy` runtime.
- Python and Java modes execute the supported robot API statements only (`robot.forward`, `robot.turn`, `robot.setSpeed`, `robot.wait`, `robot.scan`, and logging). Variables, loops, functions, and general Python or Java programs are not executed.
- JavaScript keeps the original async robot API. Block coding builds the same supported command sequence without typing code.

## Sign-in and run records

The public leaderboard is visible without signing in. Submitting a run and viewing personal run history require GitHub sign-in. The API verifies a signed, HTTP-only session cookie and uses the GitHub account ID as the record owner. It stores the account name, selected language, and run metrics; control code is never sent to the server. Existing anonymous runs remain visible as legacy public leaderboard entries, but cannot be attributed to a GitHub account or shown in personal history.

To enable GitHub sign-in, create a free GitHub OAuth App with this callback URL:

    https://robot-sim-psi.vercel.app/api/auth/callback

Set these variables on the Render API service (the session secret should be a random value of at least 32 characters):

- `GITHUB_CLIENT_ID`
- `GITHUB_CLIENT_SECRET`
- `SESSION_SECRET`
- `APP_ORIGIN=https://robot-sim-psi.vercel.app`

The API fails closed: until the GitHub OAuth variables are set, run-record submission and personal-history endpoints reject requests. The public leaderboard remains readable.