import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlayer, updatePlayer, checkCollisions, getTrailRadius, wrapAroundWalls, Player } from '../src/player';

const ARENA = { width: 800, height: 600 };

// Holes are the only source of randomness in updatePlayer(); pin it so these
// tests are deterministic. Tests that need a hole open one explicitly.
Math.random = () => 1;

// Ids 1-4 are the ones with key bindings, so tests must stay inside that range.
function playerAt(x: number, y: number, angle = 0, id = 1): Player {
    return createPlayer(id, `P${id}`, x, y, angle, '#fff');
}

/** Run the player forward n steps with no keys held. */
function advance(player: Player, steps: number, others: Player[] = [player]): void {
    for (let i = 0; i < steps; i++) {
        updatePlayer(player, {});
        if (checkCollisions(player, ARENA.width, ARENA.height, others)) return;
    }
}

test('a player driving through open space never dies', () => {
    const player = playerAt(50, 300, 0);
    for (let i = 0; i < 400; i++) {
        updatePlayer(player, {});
        const collision = checkCollisions(player, ARENA.width, ARENA.height, [player]);
        // 300 steps at speed 2 = 600px, so it does eventually reach the wall.
        if (collision) {
            assert.equal(collision.cause, 'boundary');
            assert.equal(collision.edge, 'right');
            assert.ok(player.x + player.radius >= ARENA.width, 'died before reaching the wall');
            return;
        }
    }
    assert.fail('expected the player to reach the right wall');
});

test('a player never collides with the trail immediately behind its own head', () => {
    // Hold a hard turn for several full circles: the tightest possible loop.
    const player = playerAt(400, 300, 0);
    const keys = { arrowleft: true };
    for (let i = 0; i < 600; i++) {
        updatePlayer(player, keys);
        const collision = checkCollisions(player, ARENA.width, ARENA.height, [player]);
        if (collision) {
            // A full circle at max turn rate takes 120 steps, so closing the
            // loop is a legitimate self-collision - just not in the first lap.
            assert.equal(collision.cause, 'own-trail');
            assert.ok(i > 100, `died after only ${i} steps of a ${120}-step circle`);
            return;
        }
    }
    assert.fail('expected the circle to eventually close on itself');
});

test('the self-immune band survives a speed boost', () => {
    // SPEED_BOOST lays trail points 1.5x further apart. A fixed "skip the last
    // N points" rule changes meaning here; a distance-based one does not.
    const player = playerAt(400, 300, 0);
    player.activeEffects.SPEED_BOOST = performance.now() + 60_000;
    const keys = { arrowleft: true };
    for (let i = 0; i < 200; i++) {
        updatePlayer(player, keys);
        const collision = checkCollisions(player, ARENA.width, ARENA.height, [player]);
        if (collision) {
            assert.equal(collision.cause, 'own-trail');
            assert.ok(i > 100, `died after only ${i} steps while boosted`);
            return;
        }
    }
});

test('collision distance matches the width the trail was drawn at', () => {
    const victim = playerAt(100, 100);
    const other = playerAt(300, 300, 0, 2);
    // Lay down a horizontal trail at y=300.
    advance(other, 60, [other]);

    const trailPoint = other.path.find(p => p && p.x > 320)!;
    assert.ok(trailPoint);

    // Just outside the combined radii: alive.
    victim.x = trailPoint.x;
    victim.y = trailPoint.y - (victim.radius + trailPoint.r) - 0.5;
    assert.equal(checkCollisions(victim, ARENA.width, ARENA.height, [victim, other]), null);

    // Just inside: dead, and reported against the right player.
    victim.y = trailPoint.y - (victim.radius + trailPoint.r) + 0.5;
    const collision = checkCollisions(victim, ARENA.width, ARENA.height, [victim, other]);
    assert.ok(collision, 'expected a trail collision');
    assert.equal(collision.cause, 'trail');
    assert.equal(collision.otherPlayerId, other.id);
});

test('a thin trail is thin to collide with, and stays thin after the effect ends', () => {
    const other = playerAt(300, 300, 0, 2);
    other.activeEffects.THIN_TRAIL = performance.now() + 60_000;
    const thinRadius = getTrailRadius(other);
    assert.ok(thinRadius < other.radius, 'THIN_TRAIL should shrink the trail');
    advance(other, 60, [other]);

    // Effect expires - but the trail that was laid down thin must stay thin,
    // both visually and for collisions.
    delete other.activeEffects.THIN_TRAIL;
    const trailPoint = other.path.find(p => p && p.x > 320)!;
    assert.equal(trailPoint.r, thinRadius);

    const victim = playerAt(100, 100);
    victim.x = trailPoint.x;
    // A gap that would be lethal against a full-width trail...
    victim.y = trailPoint.y - (victim.radius + other.radius) + 0.5;
    assert.equal(
        checkCollisions(victim, ARENA.width, ARENA.height, [victim, other]),
        null,
        'died on empty space beside a visibly thin trail'
    );
});

test('a thick trail is lethal across its full drawn width', () => {
    const other = playerAt(300, 300, 0, 2);
    other.activeEffects.THICK_TRAIL = performance.now() + 60_000;
    advance(other, 60, [other]);

    const trailPoint = other.path.find(p => p && p.x > 320)!;
    assert.ok(trailPoint.r > other.radius);

    const victim = playerAt(100, 100);
    victim.x = trailPoint.x;
    victim.y = trailPoint.y - (victim.radius + trailPoint.r) + 0.5;
    const collision = checkCollisions(victim, ARENA.width, ARENA.height, [victim, other]);
    assert.ok(collision, 'a visibly thick trail should be lethal across its width');
});

test('every edge of the arena is reported', () => {
    const cases: Array<[number, number, string]> = [
        [1, 300, 'left'],
        [ARENA.width - 1, 300, 'right'],
        [400, 1, 'top'],
        [400, ARENA.height - 1, 'bottom'],
    ];
    for (const [x, y, edge] of cases) {
        const player = playerAt(x, y);
        const collision = checkCollisions(player, ARENA.width, ARENA.height, [player]);
        assert.ok(collision, `expected a ${edge} collision`);
        assert.equal(collision.cause, 'boundary');
        assert.equal(collision.edge, edge);
    }
});

test('a player just inside every edge survives', () => {
    const r = 5;
    const inset = r + 0.5;
    for (const [x, y] of [[inset, 300], [ARENA.width - inset, 300], [400, inset], [400, ARENA.height - inset]]) {
        const player = playerAt(x!, y!);
        assert.equal(
            checkCollisions(player, ARENA.width, ARENA.height, [player]),
            null,
            `died at (${x}, ${y}) while still inside the arena`
        );
    }
});

test('only wall-passing effects survive the boundary', () => {
    const wall = playerAt(1, 1); // Deep in the corner, definitely out of bounds
    assert.ok(checkCollisions(wall, ARENA.width, ARENA.height, [wall]));

    wall.activeEffects.INVINCIBLE = performance.now() + 1000;
    assert.equal(checkCollisions(wall, ARENA.width, ARENA.height, [wall]), null);
    delete wall.activeEffects.INVINCIBLE;

    wall.activeEffects.GHOST_MODE = performance.now() + 1000;
    assert.equal(checkCollisions(wall, ARENA.width, ARENA.height, [wall]), null);
    delete wall.activeEffects.GHOST_MODE;

    // A hole is a gap in your own trail, not permission to leave the arena.
    // Letting it through the wall carried players ~22px past the border before
    // killing them, out in the black where nothing was drawn.
    wall.isMakingHole = true;
    const collision = checkCollisions(wall, ARENA.width, ARENA.height, [wall]);
    assert.ok(collision, 'a hole must not carry a player through a wall');
    assert.equal(collision.cause, 'boundary');
});

test('a hole still protects against trails', () => {
    const other = playerAt(300, 300, 0, 2);
    advance(other, 60, [other]);
    const trailPoint = other.path.find(p => p && p.x > 320)!;

    const victim = playerAt(trailPoint.x, trailPoint.y);
    assert.ok(checkCollisions(victim, ARENA.width, ARENA.height, [victim, other]), 'sanity: normally lethal');

    victim.isMakingHole = true;
    assert.equal(checkCollisions(victim, ARENA.width, ARENA.height, [victim, other]), null);
});

test('wall-passing players wrap instead of flying off into the void', () => {
    const ghost = playerAt(-6, 300);
    ghost.activeEffects.GHOST_MODE = performance.now() + 10_000;
    assert.equal(wrapAroundWalls(ghost, ARENA.width, ARENA.height), true);
    assert.ok(ghost.x > ARENA.width, `expected to reappear on the right, got x=${ghost.x}`);
    // The trail must be broken, not dragged across the whole arena.
    assert.equal(ghost.path[ghost.path.length - 2], null);

    const below = playerAt(400, ARENA.height + 6);
    below.activeEffects.INVINCIBLE = performance.now() + 10_000;
    assert.equal(wrapAroundWalls(below, ARENA.width, ARENA.height), true);
    assert.ok(below.y < 0, `expected to reappear at the top, got y=${below.y}`);

    // Still inside, or without the effect: nothing happens.
    const inside = playerAt(400, 300);
    inside.activeEffects.GHOST_MODE = performance.now() + 10_000;
    assert.equal(wrapAroundWalls(inside, ARENA.width, ARENA.height), false);

    const ordinary = playerAt(-6, 300);
    assert.equal(wrapAroundWalls(ordinary, ARENA.width, ARENA.height), false);
    assert.equal(ordinary.x, -6, 'a normal player is left where they are, to die at the wall');
});

test('a trail gap (hole) is not lethal', () => {
    const other = playerAt(300, 300, 0, 2);
    advance(other, 20, [other]);
    other.isMakingHole = true;
    other.holeTimer = 11;
    advance(other, 11, [other]);
    other.isMakingHole = false;
    advance(other, 20, [other]);

    // Everything laid down while the hole was open is a null, so a player
    // crossing that stretch must survive.
    const gapStart = other.path.findIndex(p => p === null);
    assert.ok(gapStart > 0, 'expected a gap in the trail');

    const before = other.path[gapStart - 1]!;
    const after = other.path.slice(gapStart).find(p => p)!;
    const midX = (before.x + after.x) / 2;

    const victim = playerAt(midX, 300);
    // Only meaningful if the gap is actually wider than the collision radius.
    if (Math.abs(after.x - before.x) > 2 * (victim.radius + before.r)) {
        assert.equal(
            checkCollisions(victim, ARENA.width, ARENA.height, [victim, other]),
            null,
            'died in the middle of a visible gap'
        );
    }
});
