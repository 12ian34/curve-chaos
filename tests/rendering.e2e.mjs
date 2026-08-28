/**
 * End-to-end rendering checks.
 *
 * The bug these exist for: gameplay happens in CSS pixels, but the canvas
 * backing store is `devicePixelRatio` times bigger. If the arena border is
 * drawn scaled and the players are drawn unscaled, you get an invisible wall
 * partway across the visible arena and players die on empty space.
 *
 * So: run the real game in a real browser at several pixel ratios, then read
 * the pixels back and check that what is drawn is exactly what the collision
 * code uses.
 *
 * Usage: node tests/rendering.e2e.mjs
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 5177;
const URL = `http://localhost:${PORT}/`;

let failures = 0;
let checks = 0;

function check(name, condition, detail = '') {
    checks++;
    if (condition) {
        console.log(`  ✔ ${name}`);
    } else {
        failures++;
        console.log(`  ✖ ${name}${detail ? ` - ${detail}` : ''}`);
    }
}

function startServer() {
    const server = spawn('npx', ['vite', '--port', String(PORT), '--strictPort'], {
        cwd: ROOT,
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('vite did not start in time')), 30000);
        server.stdout.on('data', chunk => {
            if (chunk.toString().includes('ready in') || chunk.toString().includes(String(PORT))) {
                clearTimeout(timer);
                setTimeout(() => resolve(server), 500);
            }
        });
        server.stderr.on('data', c => process.stderr.write(`[vite] ${c}`));
        server.on('error', reject);
    });
}

/** Read the canvas back and locate the drawn arena border, in device pixels. */
const findDrawnBorder = () => {
    const canvas = document.getElementById('gameCanvas');
    const context = canvas.getContext('2d');
    const isBorder = (d, i) => d[i] > 80 && d[i + 1] > 80 && d[i + 2] > 80;

    // Scan a horizontal strip across the middle for the vertical border line.
    const row = context.getImageData(0, Math.floor(canvas.height / 2), canvas.width, 1).data;
    let right = -1;
    for (let x = 0; x < canvas.width; x++) {
        if (isBorder(row, x * 4)) right = x;
    }

    // Scan a vertical strip for the horizontal border line, staying left of
    // the leaderboard panel.
    const column = context.getImageData(Math.floor(right / 2), 0, 1, canvas.height).data;
    let bottom = -1;
    for (let y = 0; y < canvas.height; y++) {
        if (isBorder(column, y * 4)) bottom = y;
    }

    return { right, bottom, canvasWidth: canvas.width, canvasHeight: canvas.height };
};

/** Colour of a single device pixel. */
const samplePixel = ([x, y]) => {
    const context = document.getElementById('gameCanvas').getContext('2d');
    const d = context.getImageData(Math.round(x), Math.round(y), 1, 1).data;
    return [d[0], d[1], d[2]];
};

async function runForRatio(browser, deviceScaleFactor) {
    console.log(`\n--- devicePixelRatio ${deviceScaleFactor} ---`);
    const context = await browser.newContext({
        viewport: { width: 1100, height: 800 },
        deviceScaleFactor,
    });
    const page = await context.newPage();
    const consoleErrors = [];
    page.on('console', msg => {
        if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', err => consoleErrors.push(String(err)));

    await page.goto(URL);
    await page.waitForFunction(() => !!window.curveChaos);

    const dpr = await page.evaluate(() => window.curveChaos.getDpi());
    check('page reports the expected pixel ratio', dpr === deviceScaleFactor, `got ${dpr}`);

    await page.evaluate(() => window.curveChaos.start('Classic', 2));
    // Let a few frames render.
    await page.waitForTimeout(300);

    const arena = await page.evaluate(() => window.curveChaos.getArena());
    const border = await page.evaluate(findDrawnBorder);

    // --- The core check: drawn arena == collision arena ---
    const expectedRight = arena.width * dpr;
    const expectedBottom = arena.height * dpr;
    check(
        'the drawn right wall is where the collision right wall is',
        Math.abs(border.right - expectedRight) <= 2 * dpr,
        `drawn at ${border.right}px, collisions at ${expectedRight}px (a ${(border.right / expectedRight).toFixed(2)}x mismatch)`
    );
    check(
        'the drawn bottom wall is where the collision bottom wall is',
        Math.abs(border.bottom - expectedBottom) <= 2 * dpr,
        `drawn at ${border.bottom}px, collisions at ${expectedBottom}px (a ${(border.bottom / expectedBottom).toFixed(2)}x mismatch)`
    );

    // --- Trails are drawn in the same space the collision code reads ---
    // Every trail point the simulation holds must have that player's colour on
    // screen at the matching device pixel. This is the thing that was broken:
    // the trail data was in CSS pixels and drawn straight into a dpr-scaled
    // backing store, so trails sat in the top-left corner of the arena.
    // Retry if the round happens to end while the trail is building - the
    // game-over panel covers the middle of the arena and would hide trail.
    for (let attempt = 0; attempt < 5; attempt++) {
        await page.waitForTimeout(700); // Let a decent trail build up
        if (await page.evaluate(() => window.curveChaos.getState() === 'Running')) break;
        await page.evaluate(() => window.curveChaos.start('Classic', 2));
    }
    const trailProbe = await page.evaluate(() => {
        const dpr = window.curveChaos.getDpi();
        const context = document.getElementById('gameCanvas').getContext('2d');
        const player = window.curveChaos.getPlayers()[0];
        const rgb = [
            parseInt(player.color.slice(1, 3), 16),
            parseInt(player.color.slice(3, 5), 16),
            parseInt(player.color.slice(5, 7), 16),
        ];
        const near = (x, y) => {
            // Allow a pixel of slop for antialiasing along the stroke.
            const d = context.getImageData(Math.round(x) - 1, Math.round(y) - 1, 3, 3).data;
            for (let i = 0; i < d.length; i += 4) {
                if (Math.abs(d[i] - rgb[0]) < 40 && Math.abs(d[i + 1] - rgb[1]) < 40 && Math.abs(d[i + 2] - rgb[2]) < 40) {
                    return true;
                }
            }
            return false;
        };

        // Skip the newest points: the head is drawn over them.
        const points = player.path.filter(Boolean).slice(5, -15);
        const stride = Math.max(1, Math.floor(points.length / 25));
        let scaledHits = 0;
        let unscaledHits = 0;
        let sampled = 0;
        for (let i = 0; i < points.length; i += stride) {
            const point = points[i];
            sampled++;
            if (near(point.x * dpr, point.y * dpr)) scaledHits++;
            if (dpr > 1 && near(point.x, point.y)) unscaledHits++;
        }
        return { sampled, scaledHits, unscaledHits, color: player.color };
    });

    check(
        'every trail point is drawn where the collision code thinks it is',
        trailProbe.sampled > 5 && trailProbe.scaledHits >= trailProbe.sampled * 0.9,
        `only ${trailProbe.scaledHits}/${trailProbe.sampled} trail points had ${trailProbe.color} on screen`
    );

    if (dpr > 1) {
        // The old bug drew the world unscaled, so trail pixels appeared at
        // position/dpr instead - i.e. squashed into the top-left quadrant.
        check(
            'the world is not drawn unscaled in the corner of the canvas',
            trailProbe.unscaledHits <= trailProbe.sampled * 0.1,
            `${trailProbe.unscaledHits}/${trailProbe.sampled} trail points also appeared at the unscaled position`
        );
    }

    // --- Play out a full round and check every death is explainable ---
    await page.evaluate(() => window.curveChaos.start('Arcade', 2));
    await page.evaluate(() => {
        // Drive both players so they actually crash into things.
        let tick = 0;
        window.__driver = setInterval(() => {
            tick++;
            const press = (key, down) => document.dispatchEvent(
                new KeyboardEvent(down ? 'keydown' : 'keyup', { key })
            );
            const keys = ['ArrowLeft', 'ArrowRight', 'a', 'd'];
            for (const key of keys) press(key, false);
            if (tick % 3 !== 0) {
                press(keys[tick % keys.length], true);
            }
        }, 90);
    });

    await page.waitForFunction(
        () => window.curveChaos.getState() !== 'Running' || window.curveChaos.getDeaths().length > 0,
        { timeout: 60000 }
    );
    await page.evaluate(() => clearInterval(window.__driver));

    const deaths = await page.evaluate(() => window.curveChaos.getDeaths());
    check('the round produced at least one death to inspect', deaths.length > 0, `${deaths.length} deaths`);

    for (const death of deaths) {
        const label = `${death.name} (${death.cause})`;
        if (death.cause === 'boundary') {
            const atEdge =
                death.x <= 5.5 ||
                death.y <= 5.5 ||
                death.x >= death.arena.width - 5.5 ||
                death.y >= death.arena.height - 5.5;
            check(
                `${label} died at an actual wall`,
                atEdge,
                `died at (${death.x}, ${death.y}) but the arena is ${death.arena.width}x${death.arena.height}`
            );
        } else {
            check(
                `${label} died touching the trail it hit`,
                death.distance <= death.threshold,
                `gap was ${death.distance} but the lethal distance is ${death.threshold}`
            );
        }
        check(
            `${label} died inside the arena it was shown`,
            death.x >= -1 && death.y >= -1 &&
                death.x <= death.arena.width + 1 && death.y <= death.arena.height + 1,
            `died at (${death.x}, ${death.y}) in a ${death.arena.width}x${death.arena.height} arena`
        );
    }

    check('no console errors', consoleErrors.length === 0, consoleErrors.join(' | '));

    // Keep a picture for eyeballing.
    await page.evaluate(() => window.curveChaos.setDebugOverlay(true));
    await page.waitForTimeout(120);
    const shot = path.join(ROOT, `.test-output/round-dpr${deviceScaleFactor}.png`);
    await page.screenshot({ path: shot });
    console.log(`  → screenshot: ${path.relative(ROOT, shot)}`);

    await context.close();
}

const server = await startServer();
const browser = await chromium.launch();
try {
    for (const ratio of [1, 2, 3]) {
        await runForRatio(browser, ratio);
    }
} finally {
    await browser.close();
    server.kill();
}

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exit(failures === 0 ? 0 : 1);
