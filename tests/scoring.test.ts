import test from 'node:test';
import assert from 'node:assert/strict';
import { pointsForRank, sessionTargetScore, isSessionWon, SESSION_WIN_MARGIN } from '../src/scoring';
import { POWERUP_KINDS, KIND_STYLES, getPowerupKind, POWERUP_CONSTANTS, PowerupType } from '../src/powerup';

test('a 1v1 round scores 1-0', () => {
    assert.equal(pointsForRank(0, 2), 1); // Winner
    assert.equal(pointsForRank(1, 2), 0); // Loser
});

test('you score one point per opponent outlasted', () => {
    assert.deepEqual([0, 1, 2].map(rank => pointsForRank(rank, 3)), [2, 1, 0]);
    assert.deepEqual([0, 1, 2, 3].map(rank => pointsForRank(rank, 4)), [3, 2, 1, 0]);
});

test('last place always scores nothing, and points are never negative', () => {
    for (let playerCount = 1; playerCount <= 4; playerCount++) {
        assert.equal(pointsForRank(playerCount - 1, playerCount), 0);
        // Ranks beyond the player count shouldn't happen, but must stay sane.
        assert.equal(pointsForRank(playerCount + 3, playerCount), 0);
    }
});

test('a round always awards the same total, whatever the player count', () => {
    for (let playerCount = 2; playerCount <= 4; playerCount++) {
        const total = Array.from({ length: playerCount }, (_, rank) => pointsForRank(rank, playerCount))
            .reduce((a, b) => a + b, 0);
        // n*(n-1)/2 - every pair of players contributes exactly one point.
        assert.equal(total, (playerCount * (playerCount - 1)) / 2);
    }
});

test('the session target scales with the player count', () => {
    assert.equal(sessionTargetScore(2), 10); // ~10 round wins in a 1v1
    assert.equal(sessionTargetScore(3), 20);
    assert.equal(sessionTargetScore(4), 30); // Unchanged from before
    assert.ok(sessionTargetScore(1) > 0, 'a solo target must not be zero');
});

test('a session is reachable in a sane number of 1v1 rounds', () => {
    // The old code paired 1-0 scoring with a fixed target of 30, which would
    // have made a 1v1 take 30 round wins.
    const roundsToWin = sessionTargetScore(2) / pointsForRank(0, 2);
    assert.ok(roundsToWin <= 12, `a 1v1 should not need ${roundsToWin} wins`);
});

test('the session needs both the target and the margin', () => {
    const target = sessionTargetScore(2);
    assert.equal(isSessionWon([target - 1, 0], 2), false, 'below target');
    assert.equal(isSessionWon([target, target - 1], 2), false, 'target but only 1 ahead');
    assert.equal(isSessionWon([target, target - SESSION_WIN_MARGIN], 2), true);
    assert.equal(isSessionWon([target + 5, target + 4], 2), false, 'still neck and neck');
});

test('session win checks do not depend on score order', () => {
    assert.equal(isSessionWon([0, 12], 2), isSessionWon([12, 0], 2));
    assert.equal(isSessionWon([12, 0], 2), true);
});

test('a fresh session is not already won', () => {
    assert.equal(isSessionWon([0, 0], 2), false);
    assert.equal(isSessionWon([], 2), false);
});

test('every powerup is classified, and only as good, bad or wild', () => {
    const types = Object.keys(POWERUP_CONSTANTS).filter(
        key => typeof (POWERUP_CONSTANTS as Record<string, unknown>)[key] === 'object'
    ) as PowerupType[];
    assert.ok(types.length >= 9, 'expected the full powerup list');

    for (const type of types) {
        const kind = POWERUP_KINDS[type];
        assert.ok(kind, `${type} has no good/bad classification`);
        assert.ok(['good', 'bad', 'wild'].includes(kind), `${type} has kind "${kind}"`);
        assert.equal(getPowerupKind(type), kind);
    }
});

test('the handicaps are marked bad', () => {
    assert.equal(getPowerupKind('REVERSE_CONTROLS'), 'bad');
    assert.equal(getPowerupKind('THICK_TRAIL'), 'bad');
});

test('the clear wins are marked good', () => {
    for (const type of ['SPEED_BOOST', 'INVINCIBLE', 'GHOST_MODE', 'CLEAR_OWN_TRAIL', 'SLOW_OTHERS', 'THIN_TRAIL'] as PowerupType[]) {
        assert.equal(getPowerupKind(type), 'good', `${type} should read as good`);
    }
});

test('each kind is distinguishable without relying on colour', () => {
    const shapes = Object.values(KIND_STYLES).map(style => `${style.sides}/${style.rotation}`);
    assert.equal(new Set(shapes).size, shapes.length, 'two kinds share an outline shape');

    const colors = Object.values(KIND_STYLES).map(style => style.color);
    assert.equal(new Set(colors).size, colors.length, 'two kinds share a colour');
});

test('no powerup symbol reads as a contradictory +/- sign', () => {
    // THICK_TRAIL used to show "+" while being a handicap.
    for (const [type, kind] of Object.entries(POWERUP_KINDS) as [PowerupType, string][]) {
        const symbol = (POWERUP_CONSTANTS[type] as { SYMBOL?: string }).SYMBOL;
        if (kind === 'bad') assert.notEqual(symbol, '+', `${type} is bad but shows a plus`);
        if (kind === 'good') assert.notEqual(symbol, '-', `${type} is good but shows a minus`);
    }
});
