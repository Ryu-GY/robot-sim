# RoboScript

A browser-based 2D robot control simulator with a Render API and PostgreSQL leaderboard.

## Local development

Start the API in one terminal after configuring a PostgreSQL DATABASE_URL:

    npm install
    npm start

The API listens on port 3001 locally (Render supplies PORT in deployment). In another terminal, serve the static frontend:

    py -m http.server 8000

Open http://localhost:8000. The frontend talks to the local API at http://localhost:3001/api.

## Deployment

- Vercel serves the static frontend from the repository root.
- Vercel rewrites /api/* requests to the Render web service.
- Render's render.yaml creates the Node API and PostgreSQL database in Singapore, both on the free plan.
- Pushes to main trigger deployments after the GitHub integrations are connected.

## Free-plan note

The Render free web service can spin down when idle. The free Postgres database expires 30 days after creation; it becomes inaccessible unless upgraded, and Render deletes it after the additional 14-day grace period. Export any leaderboard data you want to keep before expiration.

## Leaderboard behavior

Players choose a nickname and submit a completed run. The API stores only the nickname and run metrics; it never receives the control code. The leaderboard ranks each nickname by its best successful score. Submissions are public and unauthenticated, so scores are suitable for a portfolio demo rather than anti-cheat competition.
