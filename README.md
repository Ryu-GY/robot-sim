# RoboScript

A browser-based 2D simulator for programming a differential-drive robot with JavaScript.

## Run locally

From this folder, run:

    py -m http.server 8000

Open http://localhost:8000 in your browser.

The simulation uses a lightweight kinematic model. User-authored code runs in a Web Worker.

## Control API

- await robot.forward(px) — drive forward; negative values reverse
- await robot.turn(deg) — turn in place; positive values rotate clockwise
- await robot.scan() — read five range sensors (pixels)
- await robot.wait(ms) — pause for up to 30 seconds
- await robot.setSpeed(x) — set speed from 0.25x to 2x
- robot.log(value) — write to the output panel

The robot starts in the lower-left area and the goal is in the upper-right.
