// Define the types of powerups available
export type PowerupType =
    | 'SPEED_BOOST'       // Increase own speed
    | 'SLOW_OTHERS'       // Decrease speed of opponents
    | 'THIN_TRAIL'        // Make own trail temporarily thinner
    | 'INVINCIBLE'        // Pass through walls and trails temporarily (similar to hole invincibility)
    | 'REVERSE_CONTROLS' // Reverse own controls temporarily (Changed from opponents to self)
    // --- New Powerups ---
    | 'GHOST_MODE'        // Pass through walls & other trails (timed)
    | 'THICK_TRAIL'       // Increase own trail width (timed)
    | 'CLEAR_OWN_TRAIL'   // Instantly remove own trail (instantaneous)
    | 'RANDOM_TELEPORT';  // Instantly move to random safe spot (instantaneous)

// --- Powerup Constants ---
export const POWERUP_CONSTANTS = {
    SPEED_BOOST: {
        DURATION_MS: 5000, // 5 seconds
        SPEED_MULTIPLIER: 1.5, // 50% faster
        COLOR: '#FFD700', // Gold
        SYMBOL: '⚡',
    },
    SLOW_OTHERS: {
        DURATION_MS: 5000, // 5 seconds
        SPEED_MULTIPLIER: 0.7, // 30% slower
        COLOR: '#00FFFF', // Cyan
        SYMBOL: '🐌',
    },
    THIN_TRAIL: {
        DURATION_MS: 10000, // 10 seconds
        TRAIL_RADIUS_MULTIPLIER: 0.2, // Make trail 20% of original width
        COLOR: '#90EE90', // LightGreen
        SYMBOL: '🧵', // Thread - a thin trail
    },
    INVINCIBLE: {
        DURATION_MS: 3000, // 3 seconds
        COLOR: '#FF00FF', // Magenta
        SYMBOL: '🛡️', // Shield emoji
    },
    REVERSE_CONTROLS: {
        DURATION_MS: 5000, // 5 seconds
        COLOR: '#800080', // Purple
        SYMBOL: '↔️', // Left-right arrow
    },
    // --- New Powerup Constants ---
    GHOST_MODE: {
        DURATION_MS: 4000, // 4 seconds
        COLOR: '#E6E6FA', // Lavender (ghostly color)
        SYMBOL: '👻', // Ghost emoji
    },
    THICK_TRAIL: {
        DURATION_MS: 8000, // 8 seconds
        TRAIL_RADIUS_MULTIPLIER: 2.5, // Make trail 2.5x original width
        COLOR: '#FFA500', // Orange
        SYMBOL: '🧱', // Brick - a fat trail to trap yourself in
    },
    CLEAR_OWN_TRAIL: {
        // No duration - instantaneous
        COLOR: '#FFFFFF', // White
        SYMBOL: '🧹', // Broom emoji
    },
    RANDOM_TELEPORT: {
        // No duration - instantaneous
        COLOR: '#ADD8E6', // LightBlue
        SYMBOL: '🌀', // Cyclone emoji
    },
    // --- General Constants ---
    DEFAULT_RADIUS: 10, // Visual radius on canvas
    DEFAULT_LIFETIME_MS: 10000, // How long powerups stay before despawning
};

// --- Is this powerup a gift or a trap? ---
// Every pickup is shown with the shape and colour of its kind so you can tell
// at a glance whether to chase it or dodge it. Colour alone isn't enough (some
// people can't tell the green from the red), so the outline shape carries the
// same information: circle = good, octagon = bad, diamond = wildcard.
export type PowerupKind = 'good' | 'bad' | 'wild';

export const POWERUP_KINDS: Record<PowerupType, PowerupKind> = {
    SPEED_BOOST: 'good',
    SLOW_OTHERS: 'good',
    THIN_TRAIL: 'good',
    INVINCIBLE: 'good',
    GHOST_MODE: 'good',
    CLEAR_OWN_TRAIL: 'good',
    // Applied to yourself, so these are the ones to steer around.
    REVERSE_CONTROLS: 'bad',
    THICK_TRAIL: 'bad',
    // Could save you, could drop you somewhere worse.
    RANDOM_TELEPORT: 'wild',
};

export const KIND_STYLES: Record<PowerupKind, { color: string; sides: number; rotation: number; label: string }> = {
    // `sides: 0` means draw a circle.
    good: { color: '#3ddc84', sides: 0, rotation: 0, label: 'good' },
    bad: { color: '#ff4d4d', sides: 8, rotation: Math.PI / 8, label: 'bad' },
    wild: { color: '#ffc53d', sides: 4, rotation: 0, label: 'wildcard' },
};

export function getPowerupKind(type: PowerupType): PowerupKind {
    return POWERUP_KINDS[type] ?? 'wild';
}

export function getKindStyle(type: PowerupType) {
    return KIND_STYLES[getPowerupKind(type)];
}

/** Trace the outline for a kind. The shape's outer extent is exactly `radius`. */
export function traceKindShape(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, sides: number, rotation: number): void {
    ctx.beginPath();
    if (sides < 3) {
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.closePath();
        return;
    }
    for (let i = 0; i < sides; i++) {
        const angle = rotation + (i * 2 * Math.PI) / sides;
        const px = x + Math.cos(angle) * radius;
        const py = y + Math.sin(angle) * radius;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
    }
    ctx.closePath();
}

/**
 * Draw just the kind marker - the shape and colour, with no symbol inside.
 * Used for the menu legend. Coordinates and radius are in whatever space the
 * caller's context is currently using.
 */
export function drawKindBadge(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, kind: PowerupKind): void {
    const style = KIND_STYLES[kind];
    ctx.save();
    traceKindShape(ctx, x, y, radius, style.sides, style.rotation);
    ctx.fillStyle = 'rgba(16, 16, 24, 0.88)';
    ctx.fill();
    ctx.strokeStyle = style.color;
    ctx.lineWidth = Math.max(1, radius * 0.26);
    ctx.stroke();
    ctx.restore();
}

// Define the structure for a powerup object
export interface Powerup {
    id: number;
    type: PowerupType;
    x: number;
    y: number;
    radius: number;
    createdAt: number; // Timestamp (ms) when created, for spawning animations or lifetime
    // duration is now defined in POWERUP_CONSTANTS
    // duration?: number; 
}

// --- Drawing --- 
// Basic function to draw a powerup (can be customized later)
export function drawPowerup(ctx: CanvasRenderingContext2D, powerup: Powerup): void {
    const constants = POWERUP_CONSTANTS[powerup.type];
    if (!constants) return; // Should not happen

    const style = getKindStyle(powerup.type);
    // Slow pulse so pickups catch the eye without being distracting.
    const pulse = 0.75 + 0.25 * Math.sin(performance.now() / 320 + powerup.id);

    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Halo in the kind's colour - readable in peripheral vision.
    ctx.shadowColor = style.color;
    ctx.shadowBlur = 10 * pulse;

    // Dark body so the symbol stays legible whatever it is drawn on.
    traceKindShape(ctx, powerup.x, powerup.y, powerup.radius, style.sides, style.rotation);
    ctx.fillStyle = 'rgba(16, 16, 24, 0.88)';
    ctx.fill();

    // Kind-coloured outline: circle = good, octagon = bad, diamond = wildcard.
    ctx.strokeStyle = style.color;
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.shadowBlur = 0;

    // A thin inner ring in the powerup's own colour keeps types distinguishable.
    traceKindShape(ctx, powerup.x, powerup.y, powerup.radius - 3.5, style.sides, style.rotation);
    ctx.strokeStyle = constants.COLOR || '#808080';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Draw Symbol in the center
    const symbol = constants.SYMBOL;
    if (symbol) {
        ctx.fillStyle = '#ffffff';
        ctx.font = `${powerup.radius * 1.1}px 'Poppins', sans-serif`;
        ctx.fillText(symbol, powerup.x, powerup.y + 0.5);
    }

    ctx.restore();
}

// --- Effect Application (Placeholders - requires modifications to Player and Game State) ---

// This structure needs significant expansion. We need to track active effects on players.
// Maybe add an `activeEffects` array to the Player interface?

// export function applyPowerupEffect(player: Player, powerup: Powerup, allPlayers: Player[]): void {
//     console.log(`Player ${player.id} collected powerup: ${powerup.type}`);
//     switch (powerup.type) {
//         case 'SPEED_BOOST':
//             // Modify player.speed, add timer to revert
//             break;
//         case 'SLOW_OTHERS':
//             // Modify speed of other players, add timer
//             break;
//         // ... and so on
//     }
// }

// export function revertPowerupEffect(player: Player, effectType: PowerupType): void {
//     // Logic to revert specific effects (e.g., restore speed)
// } 