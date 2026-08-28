# curve chaos

[![Netlify Status](https://api.netlify.com/api/v1/badges/0dd106cb-b1f2-4d87-b9ce-78225e56dbeb/deploy-status)](https://app.netlify.com/sites/curvechaos/deploys)

multiplayer game inspired by "Achtung, die Kurve!"

[https://curvechaos.netlify.app](https://curvechaos.netlify.app)

## how to play

### starting a game

1. Select the number of players (1-4) using the +/- buttons.
2. Optionally, click "Change" next to a player's control keys to rebind them.
3. Select either "Classic" or "Arcade" mode. In Arcade mode, collect power-ups for temporary advantages or disadvantages.
4. Press Enter to start the game.

### playing

- Use your assigned keys to turn left or right.
- Avoid hitting the window boundaries or any player's trail (including your own, except during temporary invincibility from holes or power-ups).
- Be the last player standing to win the round.

### winning

You score one point for every opponent you outlast, so a round is 1-0 in a 1v1,
2/1/0 with three players and 3/2/1/0 with four.

The session target scales the same way - 10 points per opponent, so first to 10
in a 1v1, 20 for three players, 30 for four - and must be won by at least 2
points. The current target is shown under the scoreboard.

## features

--
check .cursor/scratchpad.md for full planning and requirements doc, including future todos
--

*   **Multiplayer:** Supports 1-4 local players.
*   **Classic Mode:** Standard gameplay - avoid walls and trails.
*   **Arcade Mode:** Classic gameplay with added power-ups. Every pickup shows
    whether it helps or hurts, by both colour and outline shape (so it still
    reads if you can't tell the green from the red):
    *   🟢 **Good** - green circle: Speed Boost, Slow Others, Thin Trail,
        Invincibility, Ghost Mode, Clear Own Trail
    *   🛑 **Bad** - red octagon: Reverse Controls, Thick Trail (both apply to
        *you*, so steer around these)
    *   🔶 **Wildcard** - amber diamond: Random Teleport
    The ring around your own head follows the same code, so you can see what
    you're carrying; a bad effect flashes and always wins over a good one.
*   **Random Names:** Players are assigned random names from various lists (English, Norwegian, Swedish, German).
*   **Configurable Controls:** Player controls can be re-bound via the main menu.
*   **Scoring System:** One point per opponent outlasted, so a 1v1 round is 1-0.
*   **Session Play:** The game continues until one player reaches the target (10 points per opponent) with at least a 2-point lead.
*   **Pause/Resume:** The game can be paused and resumed using the Space bar.
*   **Randomized Starts:** Players begin each round at random positions.
*   **Responsive:** Uses the full browser window.
*   **Leaderboard:** Displays player names and scores persistently.
*   **Debug Overlay:** Press `F2` at any time to show the collision boundary, every trail hitbox, live player state and the last few deaths. Also turns on verbose console logging.

## todo

- more powerups
- online multiplayer
- simplify ui

## stack

- typescript
- vite
- html canvas
- css
- netlify

## developers

1.  **Clone the repository:**
    ```bash
    git clone https://github.com/12ian34/curve-chaos.git
    cd curve-chaos
    ```
2.  **Install dependencies:**
    ```bash
    npm install
    ```
3.  **Run the development server:**
    ```bash
    npm run dev
    ```
4.  Open your browser to the local address provided by Vite (usually `http://localhost:5173`).

### tests

```bash
npm run typecheck   # tsc --noEmit
npm test            # collision / movement logic (node:test)
npm run test:e2e    # drives the real game in headless Chromium at several
                    # device pixel ratios and reads the canvas back, checking
                    # that what is drawn matches what the collision code uses
```

`npm run test:e2e` needs a browser once: `npx playwright install chromium`. It writes
screenshots to `.test-output/`.

### a note on coordinates

Gameplay runs in **CSS pixels**. The canvas backing store is `devicePixelRatio`
times larger, and `drawRunningGameScreen()` scales the context by `dpi` before
drawing the world, so game coordinates map 1:1 onto the visible arena. UI drawn
outside that scaled block (menus, leaderboard, overlays) multiplies by `dpi`
by hand. Anything that needs the playable area must call `getArena()` - mixing
the two spaces is what put an invisible wall halfway across the screen on
Retina displays.

