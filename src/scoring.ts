/**
 * Round and session scoring.
 *
 * A player scores one point for every opponent they outlast, so the round
 * result always scales with the number of players:
 *
 *   2 players -> 1 / 0
 *   3 players -> 2 / 1 / 0
 *   4 players -> 3 / 2 / 1 / 0
 *
 * The session target scales the same way (10 points per opponent), so a 1v1
 * is a race to 10 round wins rather than to 30 points that a 1-0 round could
 * never reach at a sensible pace.
 */

/** Points for a finishing position. Rank 0 is the winner of the round. */
export function pointsForRank(rankIndex: number, playerCount: number): number {
    return Math.max(0, playerCount - 1 - rankIndex);
}

/** Score needed to win the session. */
export function sessionTargetScore(playerCount: number): number {
    return Math.max(10, (playerCount - 1) * 10);
}

/** A session must also be won by this margin, to avoid a coin-flip finish. */
export const SESSION_WIN_MARGIN = 2;

/** Whether the leading score ends the session. `scores` need not be sorted. */
export function isSessionWon(scores: number[], playerCount: number): boolean {
    if (scores.length === 0) return false;
    const sorted = [...scores].sort((a, b) => b - a);
    const highest = sorted[0]!;
    if (highest < sessionTargetScore(playerCount)) return false;
    if (sorted.length < 2) return true;
    return highest >= sorted[1]! + SESSION_WIN_MARGIN;
}
