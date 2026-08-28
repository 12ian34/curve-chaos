import { createPlayer, updatePlayer, drawPlayer, Player, drawTrail, checkCollisions, getPlayerControls, setPlayerControl, setAllPlayerControls, NAME_LISTS, getTrailRadius, setVerboseLogging, wrapAroundWalls } from './player';
import type { CollisionInfo } from './player';
import { Powerup, PowerupType, PowerupKind, drawPowerup, drawKindBadge, POWERUP_CONSTANTS } from './powerup'; // Import powerup stuff
import { loadSettings, saveSettings } from './settings'; // Import settings functions
import { pointsForRank, sessionTargetScore, isSessionWon } from './scoring';

// --- Constants for Random Start ---
// Minimum turn radius = max_speed / turn_speed_radians_per_frame
// max_speed = 2 (base) * 1.5 (boost) = 3
// turn_speed = Math.PI / 60
const MIN_TURN_RADIUS = 3 / (Math.PI / 60); // Approx 57.3 pixels
const SAFE_ZONE_BUFFER = 2 * MIN_TURN_RADIUS; // Approx 114.6 pixels

console.log('curve chaos - loading...');

// --- Game States ---
type GameState = 'WaitingToStart' | 'Running' | 'GameOver' | 'SessionOver' | 'Paused' | 'ReadyToStartRound'; // Added ReadyToStartRound
type GameMode = 'Classic' | 'Arcade' | null; // Allow null when no mode is selected

const canvas = document.getElementById('gameCanvas') as HTMLCanvasElement | null;

if (!canvas) {
    console.error('Failed to find the canvas element with ID gameCanvas');
    alert('Could not find the game canvas element!');
    throw new Error('Canvas not found'); // Stop execution if canvas is missing
}

const ctx = canvas.getContext('2d');

if (!ctx) {
    console.error('Failed to get 2D context from canvas');
    alert('Could not initialize the game canvas. Your browser might not support it.');
    throw new Error('2D context not available'); // Stop execution if context fails
}

// --- Define Device Pixel Ratio ---
// NOTE: this is refreshed on every resize. It used to be a const captured at
// load time, which silently went stale when the window moved between a Retina
// and a non-Retina display.
let dpi = window.devicePixelRatio || 1;

// --- Playable Area (single source of truth) ---
// All gameplay - positions, speeds, collisions - happens in CSS pixels. The
// canvas backing store is `dpi` times bigger, and every draw call scales up to
// it. Anything that computes the arena must go through getArena() so that the
// border you can see is exactly the wall you crash into.
const LEADERBOARD_WIDTH = 250;
const LAYOUT_PADDING = 15;
const MIN_ARENA_SIZE = 100;

interface Arena { width: number; height: number }

function getArena(canvasEl: HTMLCanvasElement): Arena {
    return {
        width: Math.max(MIN_ARENA_SIZE, canvasEl.clientWidth - LEADERBOARD_WIDTH - (2 * LAYOUT_PADDING)),
        height: Math.max(MIN_ARENA_SIZE, canvasEl.clientHeight),
    };
}

// --- Debug Tooling ---
// F2 toggles a collision overlay (arena bounds + hitboxes) and verbose logging.
let debugOverlay = false;
interface DeathRecord {
    playerId: number;
    name: string;
    cause: string;
    x: number;
    y: number;
    edge?: string;
    otherPlayerId?: number;
    distance?: number;
    threshold?: number;
    arena: Arena;
    dpi: number;
    speed: number;
    effects: string[];
    at: number;
}
const deathLog: DeathRecord[] = [];

console.log('Canvas context acquired. Initializing game...');

// --- Load Initial Settings ---
const initialSettings = loadSettings();
console.log('Loaded initial settings:', initialSettings);
setAllPlayerControls(initialSettings.controls); // Apply loaded controls

// --- Game State Variables ---
// let player1: Player | null = null; // Replaced by players array
let players: Player[] = []; // Array to hold all player objects
let gameState: GameState = 'WaitingToStart'; // Start in waiting state
let selectedGameMode: GameMode = null; // Start with no mode selected
let activePowerups: Powerup[] = []; // List to hold active powerups
let nextPowerupId = 0; // Simple ID counter
let lastPowerupSpawnTime = 0; // Initialize to 0
const POWERUP_SPAWN_INTERVAL = 3000; // milliseconds (e.g., every 3 seconds)
const POWERUP_RADIUS = 10;
let eliminationOrder: number[] = []; // Array to store player IDs in elimination order

// --- Pause State Variables ---
let pauseStartTime: number | null = null;

// State for key binding process
let waitingForKeyBinding: { playerId: number; direction: 'left' | 'right' } | null = null;
let selectedPlayerCount = initialSettings.playerCount; // Use loaded player count
let lastScores: { [playerId: number]: number } = {}; // Store scores between rounds
let playerNames: { [id: number]: string } = {}; // Store assigned names for the session
let confirmingExitToMenu: boolean = false; // Flag for exit confirmation

// --- Mode Selection Buttons ---
interface Button {
    x: number;
    y: number;
    width: number;
    height: number;
    text: string;
    mode: GameMode;
    radius: number;
}

// --- Key Binding Buttons ---
interface KeyBindButton {
    x: number;
    y: number;
    width: number;
    height: number;
    playerId: number;
    direction: 'left' | 'right';
    text?: string; // Optional text like "Change"
}

// --- Player Count Buttons ---
interface PlayerCountButton {
    x: number;
    y: number;
    width: number;
    height: number;
    action: 'increase' | 'decrease';
    text: string;
}

let modeButtons: Button[] = []; // Buttons need recalculating on resize
let keyBindButtons: KeyBindButton[] = []; // Store key binding buttons here
let playerCountButtons: PlayerCountButton[] = []; // Store player count buttons

// --- Canvas Resizing --- 
function resizeCanvas() {
    if (!canvas || !ctx) return;
    // --- Refresh the pixel ratio (it changes when moving between displays) ---
    dpi = window.devicePixelRatio || 1;
    console.log(`Resizing canvas to ${window.innerWidth}x${window.innerHeight} CSS px (dpr ${dpi})`);
    // --- Keep high-resolution backing store ---
    canvas.width = window.innerWidth * dpi;
    canvas.height = window.innerHeight * dpi;
    // --- Set CSS display size --- 
    canvas.style.width = `${window.innerWidth}px`;
    canvas.style.height = `${window.innerHeight}px`;
    // --- REMOVE the context scaling --- 
    // ctx.scale(window.devicePixelRatio, window.devicePixelRatio);
    // Reset buttons so they are recalculated with new dimensions
    modeButtons = [];
    keyBindButtons = [];
    playerCountButtons = [];

    // A resize moves the walls. Anyone left outside would be killed by a wall
    // that wasn't there a frame ago, so pull them back in instead.
    if (gameState === 'Running') {
        const arena = getArena(canvas);
        for (const player of players) {
            if (!player.isAlive) continue;
            const clampedX = Math.min(Math.max(player.x, player.radius + 1), arena.width - player.radius - 1);
            const clampedY = Math.min(Math.max(player.y, player.radius + 1), arena.height - player.radius - 1);
            if (clampedX !== player.x || clampedY !== player.y) {
                console.log(`Resize moved Player ${player.id} back inside the arena: (${player.x.toFixed(0)}, ${player.y.toFixed(0)}) -> (${clampedX.toFixed(0)}, ${clampedY.toFixed(0)})`);
                player.x = clampedX;
                player.y = clampedY;
                player.path.push(null); // Don't draw a line across the arena
                player.path.push({ x: clampedX, y: clampedY, r: getTrailRadius(player) });
            }
        }
    }

    // Redraw the current state immediately after resize
    drawGameState(ctx, players);
}

// --- Function to Assign Initial Player Names ---
function assignInitialPlayerNames(count: number) {
    playerNames = {}; // Clear previous names
    const nationalities = ['English', 'Norwegian', 'Swedish', 'German'] as (keyof typeof NAME_LISTS)[];
    console.log(`Assigning names for ${count} players...`);
    for (let i = 0; i < count; i++) {
        const playerId = i + 1;
        const nationality = nationalities[i % nationalities.length];
        let randomName = `Player ${playerId}`; // Default name
        if (nationality && NAME_LISTS[nationality]) {
            const nameList = NAME_LISTS[nationality];
            if (nameList.length > 0) {
                randomName = nameList[Math.floor(Math.random() * nameList.length)]!;
            }
        }
        playerNames[playerId] = randomName;
        console.log(` -> Player ${playerId} (${nationality || 'Unknown'}) assigned name: ${randomName}`);
    }
}

// --- Initialization ---
function initializeGame(gameCanvas: HTMLCanvasElement, playerCount: number, previousScores: { [id: number]: number } = {}): Player[] {
    console.log(`Initializing game objects for ${playerCount} players...`);
    console.log('Using previous scores:', previousScores);

    // --- Use client dimensions for layout/spawn calculations ---
    const arena = getArena(gameCanvas);
    const playableWidth = arena.width;
    const h = arena.height;
    const playerColors = ['#ff4d4d', '#4dff4d', '#ff4dff', '#4dffff']; // Use the updated colors

    console.log(`Arena: ${playableWidth.toFixed(0)}x${h.toFixed(0)} CSS px (dpr ${dpi})`);

    const newPlayers: Player[] = [];

    // --- Calculate Safe Zone --- (Using playableWidth based on clientWidth)
    let minX = SAFE_ZONE_BUFFER;
    let maxX = playableWidth - SAFE_ZONE_BUFFER;
    let minY = SAFE_ZONE_BUFFER;
    let maxY = h - SAFE_ZONE_BUFFER; // Based on clientHeight

    // Ensure safe zone is valid (buffer isn't larger than canvas/playable area)
    if (minX >= maxX || minY >= maxY) {
        console.error("Playable area too small for the required safe zone buffer! Players might spawn outside.");
        // Clamp values to prevent negative range
        minX = Math.min(minX, playableWidth / 2);
        maxX = Math.max(maxX, playableWidth / 2);
        minY = Math.min(minY, h / 2);
        maxY = Math.max(maxY, h / 2);
    }

    console.log(`Safe spawn zone: X[${minX.toFixed(1)}-${maxX.toFixed(1)}], Y[${minY.toFixed(1)}-${maxY.toFixed(1)}]`);

    // Define the order of nationalities for players 1-4
    const nationalities = ['English', 'Norwegian', 'Swedish', 'German'] as (keyof typeof NAME_LISTS)[];

    // Players must not spawn on top of each other - two heads within a turn
    // circle of one another can be an unavoidable head-on crash a second into
    // the round. Try to keep them a couple of turn diameters apart.
    const desiredSeparation = Math.min(
        4 * MIN_TURN_RADIUS,
        // ...but never ask for more room than the spawn box can provide.
        Math.max(maxX - minX, maxY - minY) * 0.5
    );
    const takenSpawns: { x: number; y: number }[] = [];

    function pickSpawn(): { x: number; y: number } {
        let best = { x: 0, y: 0 };
        let bestDistance = -1;
        // Rejection sampling with a bounded number of tries, keeping the most
        // isolated candidate so this can never fail or hang.
        for (let attempt = 0; attempt < 60; attempt++) {
            const candidate = {
                x: Math.random() * (maxX - minX) + minX,
                y: Math.random() * (maxY - minY) + minY,
            };
            let nearest = Infinity;
            for (const taken of takenSpawns) {
                nearest = Math.min(nearest, Math.hypot(candidate.x - taken.x, candidate.y - taken.y));
            }
            if (nearest > bestDistance) {
                bestDistance = nearest;
                best = candidate;
            }
            if (nearest >= desiredSeparation) break;
        }
        takenSpawns.push(best);
        return best;
    }

    // Create the selected number of players with random starting positions and names
    for (let i = 0; i < playerCount; i++) {
        const color = playerColors[i % playerColors.length]; // Cycle through colors
        if (!color) continue; // Should not happen with playerCount <= 4

        // Generate random positions within the safe zone
        const spawn = pickSpawn();
        const randomX = spawn.x;
        const randomY = spawn.y;
        const randomAngle = Math.random() * 2 * Math.PI; // Random angle (0 to 2*PI)

        // --- Assign Name ---
        const nationality = nationalities[i % nationalities.length]; // Get nationality based on player index
        let randomName = `Player ${i + 1}`; // Default name
        if (nationality && NAME_LISTS[nationality]) { // Check if nationality and list exist
            const nameList = NAME_LISTS[nationality];
            if (nameList.length > 0) { // Check if list is not empty
                randomName = nameList[Math.floor(Math.random() * nameList.length)]!;
            }
        }

        console.log(`  P${i + 1} (${nationality || 'Unknown'}): Name=${randomName}, Start(x=${randomX.toFixed(1)}, y=${randomY.toFixed(1)}, angle=${(randomAngle * 180 / Math.PI).toFixed(1)}deg)`);

        newPlayers.push(createPlayer(
            i + 1, // Player ID (1-based)
            playerNames[i + 1] || `Player ${i+1}`, // Use pre-assigned name from map
            randomX, // Use random X
            randomY, // Use random Y
            randomAngle, // Use random angle
            color,
            previousScores[i + 1] || 0 // Set initial score from map or default to 0
        ));
    }

    /* --- Old Player Creation Logic ---
    // Player 1 - Top Left
    newPlayers.push(createPlayer(
        1, 
        w * margin, 
        h * margin, 
        Math.PI / 4, // Down-Right
        'blue'
    ));
    // Player 2 - Top Right
    newPlayers.push(createPlayer(
        2, 
        w * (1 - margin), 
        h * margin, 
        (3 * Math.PI) / 4, // Down-Left
        'red'
    ));
    // Player 3 - Bottom Right
    newPlayers.push(createPlayer(
        3,
        w * (1 - margin),
        h * (1 - margin),
        (5 * Math.PI) / 4, // Up-Left
        'green'
    ));
    // Player 4 - Bottom Left
    newPlayers.push(createPlayer(
        4,
        w * margin,
        h * (1 - margin),
        (7 * Math.PI) / 4, // Up-Right
        'yellow'
    ));
    */

    activePowerups = [];
    lastPowerupSpawnTime = 0; 
    nextPowerupId = 0;

    // Reset elimination order for the new round
    eliminationOrder = [];

    console.log('Starting game with mode:', selectedGameMode);
    // gameState = 'Running'; // State change is now handled by handleKeyDown
    // console.log('Game state set to: Running');
    return newPlayers;
}

// --- Input Handling ---
// Store key states for smooth turning
const keyStates: { [key: string]: boolean } = {};

function handleKeyDown(event: KeyboardEvent) {
    const key = event.key.toLowerCase();

    // --- Debug Overlay Toggle (F2) ---
    if (key === 'f2') {
        debugOverlay = !debugOverlay;
        setVerboseLogging(debugOverlay);
        console.log(`Debug overlay ${debugOverlay ? 'ON' : 'OFF'} (dpr ${dpi}, arena`, canvas ? getArena(canvas) : null, ')');
        if (ctx && gameState !== 'Running') drawGameState(ctx, players);
        event.preventDefault();
        return;
    }

    // --- Handle Key Binding --- 
    if (waitingForKeyBinding && gameState === 'WaitingToStart') {
        console.log('Key pressed during binding:', key);
        if (key === 'escape') {
            console.log('Key binding cancelled.');
            waitingForKeyBinding = null;
        } else {
            // --- Prevent binding Space, Enter, or Escape --- 
            if (key === ' ' || key === 'spacebar' || key === 'enter' || key === 'escape') {
                console.log('Cannot bind Space, Enter, or Escape key.');
                // Keep waiting for a valid key, maybe add UI feedback later
            } else if (key.length === 1 || key.startsWith('arrow') || key.startsWith('numpad')) {
                const { playerId, direction } = waitingForKeyBinding;
                setPlayerControl(playerId, direction, key);
                waitingForKeyBinding = null;
                // --- Save settings after control change ---
                const currentControlsMap = getPlayerControls();
                const currentControlsArray = Object.values(currentControlsMap); // Convert map to array
                saveSettings({ playerCount: selectedPlayerCount, controls: currentControlsArray });
                console.log('Settings saved after control change.');
            } else {
                console.log('Ignoring unsuitable key for binding:', key);
                // Optionally provide feedback to user? For now, just ignore.
            }
        }
        // Redraw immediately to reflect change or cancellation
        if (ctx) drawGameState(ctx, players);
        return; // Stop further processing
    }

    // --- Handle Space Bar (Start/Pause/Unpause/Next Round) ---
    if (key === ' ' || key === 'spacebar') { // Handle both spacebar variations
        if (gameState === 'WaitingToStart' && selectedGameMode && !waitingForKeyBinding) {
            console.log('Space pressed, starting game with mode:', selectedGameMode);
            if (canvas && ctx) {
                lastScores = {}; // Reset scores when starting fresh from menu
                players = initializeGame(canvas, selectedPlayerCount, lastScores);
                gameState = 'Running'; // Start running immediately from main menu
            } else {
                console.error('Cannot start game, canvas or context missing!');
            }
            return;
        } else if (gameState === 'Running') {
            gameState = 'Paused';
            console.log('Game Paused');
            // Record pause start time
            pauseStartTime = performance.now(); 
            if (ctx) drawGameState(ctx, players); // Redraw to show pause screen
            return;
        } else if (gameState === 'Paused') {
            gameState = 'Running';
            console.log('Game Resumed');
            // Handle timer adjustments if pause occurred
            if (pauseStartTime !== null) {
                const pausedDuration = performance.now() - pauseStartTime;
                console.log(`Resuming after paused duration: ${pausedDuration.toFixed(0)} ms`);

                // Adjust player effect timers
                for (const player of players) {
                    for (const effectType in player.activeEffects) {
                        const expiryTime = player.activeEffects[effectType as PowerupType];
                        if (expiryTime) {
                            player.activeEffects[effectType as PowerupType] = expiryTime + pausedDuration;
                        }
                    }
                }

                // Adjust powerup spawn timestamps (to extend lifetime)
                for (const powerup of activePowerups) {
                    powerup.createdAt += pausedDuration;
                }
                
                // Adjust the global powerup spawn timer
                lastPowerupSpawnTime += pausedDuration;

                pauseStartTime = null; // Reset pause start time
            }
            // No need to redraw immediately, gameLoop will take over
            return;
        } else if (gameState === 'GameOver') {
            // --- First Space after round ends: Reset and show ready state --- 
            console.log('Space pressed in GameOver, preparing next round...');
            if (canvas && ctx) {
                // Initialize resets players, scores are preserved via lastScores
                players = initializeGame(canvas, selectedPlayerCount, lastScores);
                gameState = 'ReadyToStartRound'; 
                console.log('State set to ReadyToStartRound');
                // Draw the ready state immediately
                drawGameState(ctx, players);
            } else {
                console.error('Cannot prepare next round, canvas or context missing!');
            }
            return;
        } else if (gameState === 'ReadyToStartRound') {
            // --- Second Space: Start the round --- 
            console.log('Space pressed in ReadyToStartRound, starting round...');
            gameState = 'Running';
            console.log('State set to Running');
            // gameLoop will handle drawing the running game
            return;
        }
    }

    // --- Handle Enter Key (Return to Menu from GameOver/SessionOver) ---
    if (key === 'enter') {
        if (gameState === 'GameOver' || gameState === 'SessionOver') { // Combined condition
            if (!confirmingExitToMenu) {
                // First Enter press: Activate confirmation
                console.log('Enter pressed, requesting confirmation to exit...');
                confirmingExitToMenu = true;
                // Redraw to show confirmation prompt
                if (ctx) drawGameState(ctx, players);
            } else {
                // Second Enter press: Confirm exit
                console.log('Enter pressed again, confirming exit to main menu...');
                // Reset to initial state
                gameState = 'WaitingToStart';
                lastScores = {}; // Clear scores completely
                players = []; // Clear players array
                assignInitialPlayerNames(selectedPlayerCount); // Re-assign names for the new session
                confirmingExitToMenu = false; // Reset flag
                // Redraw the WaitingToStart screen
                if (ctx) drawGameState(ctx, players);
            }
            return; // Prevent further key processing for Enter in these states
        }
        // Note: Enter no longer starts the next round from GameOver
    }

    // --- Handle Escape Key (Return to Menu from GameOver/SessionOver) ---
    if (key === 'escape') {
        if (gameState === 'GameOver' || gameState === 'SessionOver') { // Combined condition
            if (!confirmingExitToMenu) {
                // First Escape press: Activate confirmation
                console.log('Escape pressed, requesting confirmation to exit...');
                confirmingExitToMenu = true;
                // Redraw to show confirmation prompt
                if (ctx) drawGameState(ctx, players);
            } else {
                // Second Escape press: Confirm exit
                console.log('Escape pressed again, confirming exit to main menu...');
                // Reset to initial state
                gameState = 'WaitingToStart';
                lastScores = {}; // Clear scores completely
                players = []; // Clear players array
                assignInitialPlayerNames(selectedPlayerCount); // Re-assign names for the new session
                confirmingExitToMenu = false; // Reset flag
                // Redraw the WaitingToStart screen
                if (ctx) drawGameState(ctx, players);
            }
            return; // Prevent further key processing for Escape in these states
        }
        // Note: Escape also cancels key binding (handled above)
    }

    // --- Cancel confirmation on any other key press --- 
    if (confirmingExitToMenu && key !== 'escape' && (gameState === 'GameOver' || gameState === 'SessionOver')) {
        console.log('Different key pressed, cancelling exit confirmation.');
        confirmingExitToMenu = false;
        // Redraw to show original prompt
        if (ctx) drawGameState(ctx, players);
        // Allow the other key press to be processed if needed (e.g., Space to start next round)
        // return; // No return here unless we want to block other keys during confirm
    }

    // --- Normal Key State Update (for turning) ---
    keyStates[key] = true;
}

function handleKeyUp(event: KeyboardEvent) {
    keyStates[event.key.toLowerCase()] = false; // Clear key state

    // // Handle player controls only if running (Moved to updatePlayer)
    // if (gameState !== 'Running' || !player1) return;
    // ... removed old single-player keyup logic ...
}

document.addEventListener('keydown', handleKeyDown);
document.addEventListener('keyup', handleKeyUp);

console.log('Input listeners added.');

// --- Mouse Click Handling for Buttons ---
function handleMouseClick(event: MouseEvent) {
    if (gameState !== 'WaitingToStart' || !canvas || !ctx) return; // Added ctx check

    const rect = canvas.getBoundingClientRect(); // Use canvas directly
    // --- Calculate mouse position relative to CSS pixels --- 
    const mouseX_css = event.clientX - rect.left;
    const mouseY_css = event.clientY - rect.top;
    // --- Scale mouse coordinates to match canvas internal resolution --- 
    const mouseX = mouseX_css * dpi;
    const mouseY = mouseY_css * dpi;

    // Check mode buttons first
    // Ensure buttons are calculated before checking clicks
    // if (modeButtons.length === 0) { // Calculation now happens in drawGameState
    //     calculateButtonLayout(canvas.width, canvas.height);
    // }
    let buttonClicked = false;
    for (const button of modeButtons) {
        if (
            mouseX >= button.x &&
            mouseX <= button.x + button.width &&
            mouseY >= button.y &&
            mouseY <= button.y + button.height
        ) {
            selectedGameMode = button.mode;
            console.log('Selected game mode:', selectedGameMode);
            buttonClicked = true;
            break;
        }
    }

    // Check key bind buttons if no mode button was clicked
    if (!buttonClicked) {
        for (const button of keyBindButtons) { 
            if (
                mouseX >= button.x &&
                mouseX <= button.x + button.width &&
                mouseY >= button.y &&
                mouseY <= button.y + button.height
            ) {
                waitingForKeyBinding = { playerId: button.playerId, direction: button.direction };
                console.log(`Waiting for key bind: Player ${button.playerId}, Direction: ${button.direction}`);
                buttonClicked = true;
                break;
            }
        }
    }

    // Check player count buttons if no other button was clicked
    if (!buttonClicked) {
        for (const button of playerCountButtons) {
            if (
                mouseX >= button.x &&
                mouseX <= button.x + button.width &&
                mouseY >= button.y &&
                mouseY <= button.y + button.height
            ) {
                let countChanged = false;
                if (button.action === 'increase' && selectedPlayerCount < 4) {
                    selectedPlayerCount++;
                    countChanged = true;
                    console.log('Increased player count to:', selectedPlayerCount);
                    assignInitialPlayerNames(selectedPlayerCount); // Re-assign names
                } else if (button.action === 'decrease' && selectedPlayerCount > 1) {
                    selectedPlayerCount--;
                    countChanged = true;
                    console.log('Decreased player count to:', selectedPlayerCount);
                    assignInitialPlayerNames(selectedPlayerCount); // Re-assign names
                }
                if (countChanged) {
                     // --- Save settings after player count change ---
                    const currentControlsMap = getPlayerControls();
                    const currentControlsArray = Object.values(currentControlsMap); // Convert map to array
                    saveSettings({ playerCount: selectedPlayerCount, controls: currentControlsArray });
                    console.log('Settings saved after player count change.');
                }
                buttonClicked = true;
                break;
            }
        }
    }

    // Redraw state immediately if any button was clicked
    if (buttonClicked) {
        drawGameState(ctx, players); 
    }
}

document.addEventListener('click', handleMouseClick);
window.addEventListener('resize', resizeCanvas); // Add resize listener

// --- Track the pointer so menu buttons can light up under the cursor ---
document.addEventListener('mousemove', (event: MouseEvent) => {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    menuPointer = { x: (event.clientX - rect.left) * dpi, y: (event.clientY - rect.top) * dpi };
});
document.addEventListener('mouseleave', () => { menuPointer = null; });

// --- Powerup Spawning ---
function spawnPowerup(context: CanvasRenderingContext2D): void {
    // --- Spawn inside the same arena the players are confined to ---
    const arena = getArena(context.canvas);
    const margin = POWERUP_RADIUS * 2; // Keep away from edges

    const spawnX = Math.random() * (arena.width - margin * 2) + margin;
    const spawnY = Math.random() * (arena.height - margin * 2) + margin;

    // Select a random powerup type
    const powerupTypes: PowerupType[] = [
        'SPEED_BOOST', 
        'SLOW_OTHERS', 
        'THIN_TRAIL', 
        'INVINCIBLE', 
        'REVERSE_CONTROLS',
        // --- Include New Powerups ---
        'GHOST_MODE',
        'THICK_TRAIL',
        'CLEAR_OWN_TRAIL',
        'RANDOM_TELEPORT'
    ];
    const randomIndex = Math.floor(Math.random() * powerupTypes.length);
    const type = powerupTypes[randomIndex]!;

    const newPowerup: Powerup = {
        id: nextPowerupId++,
        type,
        x: spawnX,
        y: spawnY,
        radius: POWERUP_CONSTANTS.DEFAULT_RADIUS, // Use constant
        createdAt: performance.now(), // Use performance.now() consistent with requestAnimationFrame
        // duration: type === 'INVINCIBLE' || type === 'THIN_TRAIL' || type === 'REVERSE_CONTROLS' ? 5000 : undefined, // Example duration for timed ones
    };

    activePowerups.push(newPowerup);
    console.log(`Spawned powerup: ${newPowerup.type} at (${spawnX.toFixed(0)}, ${spawnY.toFixed(0)})`);
}

// --- Teleport Helpers ---
const TELEPORT_GRACE_MS = 500; // Short invincibility after a teleport

/**
 * Find somewhere inside the arena to drop a player that isn't on top of a
 * trail. Previously RANDOM_TELEPORT picked a purely random point, which could
 * (and did) land the player inside somebody's trail for an instant death that
 * looked completely unexplained.
 */
function findSafeSpot(allPlayers: Player[], teleportingPlayer: Player): { x: number; y: number } {
    const arena = getArena(ctx!.canvas);
    const minX = Math.min(SAFE_ZONE_BUFFER, arena.width / 2);
    const maxX = Math.max(arena.width - SAFE_ZONE_BUFFER, arena.width / 2);
    const minY = Math.min(SAFE_ZONE_BUFFER, arena.height / 2);
    const maxY = Math.max(arena.height - SAFE_ZONE_BUFFER, arena.height / 2);

    // Clearance we'd be happy with: enough room to complete a turn.
    const goodClearance = MIN_TURN_RADIUS;
    // Only every Nth trail point is sampled - trails are dense enough that this
    // is plenty accurate and keeps the search cheap.
    const stride = 3;

    let best = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
    let bestClearance = -1;

    for (let attempt = 0; attempt < 40; attempt++) {
        const candidate = {
            x: Math.random() * (maxX - minX) + minX,
            y: Math.random() * (maxY - minY) + minY,
        };

        let clearance = Infinity;
        for (const other of allPlayers) {
            for (let i = 0; i < other.path.length; i += stride) {
                const point = other.path[i];
                if (!point) continue;
                clearance = Math.min(clearance, Math.hypot(candidate.x - point.x, candidate.y - point.y) - point.r);
            }
            // Don't land on another player's head either.
            if (other.id !== teleportingPlayer.id && other.isAlive) {
                clearance = Math.min(clearance, Math.hypot(candidate.x - other.x, candidate.y - other.y) - other.radius);
            }
        }

        if (clearance > bestClearance) {
            bestClearance = clearance;
            best = candidate;
        }
        if (clearance >= goodClearance) break;
    }

    return best;
}

// --- Function to Apply Powerup Effects ---
function applyPowerupEffect(player: Player, powerup: Powerup, allPlayers: Player[]): void {
    const now = performance.now();
    const effectType = powerup.type;
    let duration = 0;

    console.log(`Applying effect ${effectType} to Player ${player.id}`);

    switch (effectType) {
        case 'SPEED_BOOST':
            duration = POWERUP_CONSTANTS.SPEED_BOOST.DURATION_MS;
            // Store expiry time
            player.activeEffects[effectType] = now + duration;
            break;

        case 'INVINCIBLE':
            duration = POWERUP_CONSTANTS.INVINCIBLE.DURATION_MS;
            player.activeEffects[effectType] = now + duration;
            break;

        case 'THIN_TRAIL':
            duration = POWERUP_CONSTANTS.THIN_TRAIL.DURATION_MS;
            player.activeEffects[effectType] = now + duration;
            break;

        case 'REVERSE_CONTROLS':
            duration = POWERUP_CONSTANTS.REVERSE_CONTROLS.DURATION_MS;
            player.activeEffects[effectType] = now + duration;
            break;
        
        case 'SLOW_OTHERS':
            duration = POWERUP_CONSTANTS.SLOW_OTHERS.DURATION_MS;
            // Apply effect to all *other* living players
            for (const otherPlayer of allPlayers) {
                if (otherPlayer.id !== player.id && otherPlayer.isAlive) {
                    otherPlayer.activeEffects[effectType] = now + duration;
                    console.log(` -> Also applying ${effectType} to Player ${otherPlayer.id}`);
                }
            }
            // Note: The collecting player doesn't get the SLOW_OTHERS effect directly added to their map
            break;
        
        // --- Handle New Powerup Effects ---
        case 'GHOST_MODE':
            duration = POWERUP_CONSTANTS.GHOST_MODE.DURATION_MS;
            player.activeEffects[effectType] = now + duration;
            break;

        case 'THICK_TRAIL':
            duration = POWERUP_CONSTANTS.THICK_TRAIL.DURATION_MS;
            player.activeEffects[effectType] = now + duration;
            break;

        case 'CLEAR_OWN_TRAIL': {
            // Instantaneous: Clear the player's path array
            console.log(` -> Clearing trail for Player ${player.id}. Old length: ${player.path.length}`);
            const lastPoint = player.path[player.path.length - 1];
            player.path = [lastPoint ?? { x: player.x, y: player.y, r: getTrailRadius(player) }]; // Keep only the last point (or current pos if path is empty)
            console.log(` -> New trail length: ${player.path.length}`);
            break;
        }

        case 'RANDOM_TELEPORT': {
            // Instantaneous: Move player to a new random safe spot
            const destination = findSafeSpot(allPlayers, player);
            console.log(` -> Teleported Player ${player.id} from (${player.x.toFixed(1)}, ${player.y.toFixed(1)}) to (${destination.x.toFixed(1)}, ${destination.y.toFixed(1)})`);
            player.x = destination.x;
            player.y = destination.y;
            // Break the trail so no line is drawn across the arena, and start a
            // fresh one at the destination.
            player.path.push(null);
            player.path.push({ x: player.x, y: player.y, r: getTrailRadius(player) });
            // A brief grace period, in case the destination is still tight.
            player.activeEffects.INVINCIBLE = Math.max(
                player.activeEffects.INVINCIBLE ?? 0,
                now + TELEPORT_GRACE_MS
            );
            break;
        }
        
        // Add cases for other powerups here if needed
    }

    // Optional: Add visual/audio feedback for powerup collection
}

// --- Game Loop ---
// The simulation runs on a fixed 60Hz step, decoupled from the display refresh
// rate. Previously one animation frame == one game step, so the game ran at
// double speed on a 120Hz screen and kept changing pace on a variable-refresh
// (ProMotion) display.
const FIXED_STEP_MS = 1000 / 60;
const MAX_STEPS_PER_FRAME = 5; // Don't try to catch up more than ~83ms at once
let simulationAccumulator = 0;
let lastFrameTimestamp: number | null = null;

function recordDeath(player: Player, collision: CollisionInfo, arena: Arena): void {
    const record: DeathRecord = {
        playerId: player.id,
        name: player.name,
        cause: collision.cause,
        x: Math.round(collision.x * 10) / 10,
        y: Math.round(collision.y * 10) / 10,
        arena,
        dpi,
        speed: player.speed,
        effects: Object.keys(player.activeEffects),
        at: Math.round(performance.now()),
    };
    if (collision.edge) record.edge = collision.edge;
    if (collision.otherPlayerId !== undefined) record.otherPlayerId = collision.otherPlayerId;
    if (collision.distance !== undefined) record.distance = Math.round(collision.distance * 100) / 100;
    if (collision.threshold !== undefined) record.threshold = collision.threshold;
    deathLog.push(record);
    if (deathLog.length > 50) deathLog.shift(); // Keep the log bounded over a long session

    const where = `(${record.x}, ${record.y})`;
    if (collision.cause === 'boundary') {
        console.warn(`[death] ${player.name} (P${player.id}) hit the ${collision.edge} wall at ${where}; arena is ${arena.width.toFixed(0)}x${arena.height.toFixed(0)}`, record);
    } else {
        const owner = collision.cause === 'own-trail' ? 'their own trail' : `Player ${collision.otherPlayerId}'s trail`;
        console.warn(`[death] ${player.name} (P${player.id}) hit ${owner} at ${where} (gap ${record.distance} < ${record.threshold})`, record);
    }
}

/** One fixed-size step of the simulation. Returns false once the round is over. */
function stepSimulation(context: CanvasRenderingContext2D, currentPlayers: Player[], arena: Arena): boolean {
    let livingPlayersCount = 0;
    const collectedPowerupIds = new Set<number>(); // Track IDs of powerups collected this frame

    for (const player of currentPlayers) {
        // Pass keyStates to updatePlayer
        updatePlayer(player, keyStates);
        // Ghosting / invincible players come back on the opposite side rather
        // than disappearing off the edge of the arena.
        wrapAroundWalls(player, arena.width, arena.height);

        // Check collisions only for living players
        if (player.isAlive) {
            // --- Check Player-Trail/Boundary Collisions ---
            const collisionDetected = checkCollisions(
                player,
                arena.width, // Same arena the border is drawn from
                arena.height,
                currentPlayers // Pass the full list of players
            );
            if (collisionDetected) {
                player.isAlive = false;
                recordDeath(player, collisionDetected, arena);
                eliminationOrder.push(player.id);
                console.log('Elimination order:', eliminationOrder);
            } else {
                // --- Check Player-Powerup Collisions (only if player didn't die) ---
                if (selectedGameMode === 'Arcade') {
                    for (const powerup of activePowerups) {
                        if (collectedPowerupIds.has(powerup.id)) continue; // Already collected this frame

                        const dx = player.x - powerup.x;
                        const dy = player.y - powerup.y;
                        const distanceSquared = dx * dx + dy * dy;
                        const collisionThreshold = (player.radius + powerup.radius) * (player.radius + powerup.radius);

                        if (distanceSquared < collisionThreshold) {
                            console.log(`Player ${player.id} collected powerup ${powerup.id} (${powerup.type})`);
                            // Mark for removal (don't modify array while iterating)
                            collectedPowerupIds.add(powerup.id);
                            // TODO: Apply effect in next task (8d/8e/8f)
                            // Apply the effect immediately
                            applyPowerupEffect(player, powerup, currentPlayers);
                        }
                    }
                }
            }
        }

        // Count living players after potential collision
        if (player.isAlive) {
            livingPlayersCount++;
        }
    }

    // --- Remove Collected Powerups --- 
    if (collectedPowerupIds.size > 0) {
        const previousCount = activePowerups.length;
        activePowerups = activePowerups.filter(powerup => !collectedPowerupIds.has(powerup.id));
        console.log(`Removed ${previousCount - activePowerups.length} collected powerup(s).`);
    }

    // Check for Game Over condition (1 or 0 players left)
    if (livingPlayersCount <= 1 && currentPlayers.length > 1) { // Ensure there were >1 players initially
        // --- Round End Logic --- 
        // lastScores = {}; // Reset for the new round's scores - We'll populate this AFTER calculating scores
        
        // Determine Rank Order
        const livingPlayerIds = currentPlayers.filter(p => p.isAlive).map(p => p.id);
        // Full ranking: survivors first, then the eliminated players in reverse order
        const finalRanking = [...livingPlayerIds, ...eliminationOrder.slice().reverse()];
        console.log('Round end ranking (first is best):', finalRanking);

        // Award Points based on Rank: one point per opponent outlasted, so a
        // 1v1 round is simply 1-0 (see scoring.ts).
        finalRanking.forEach((playerId, index) => {
            const player = currentPlayers.find(p => p.id === playerId);
            if (player) {
                const points = pointsForRank(index, currentPlayers.length);
                player.score += points;
                console.log(`Awarded ${points} points to Player ${player.id}. New score: ${player.score}`);
            }
        });
        
        // --- Deprecated Winner Score Logic ---
        // const winner = currentPlayers.find(p => p.isAlive);
        // if (winner) {
        //     winner.score++;
        //     console.log(`Player ${winner.id} wins the round! New score: ${winner.score}`);
        // }
        
        // Store final scores for the next round/session end check
        lastScores = {}; // Clear before populating
        currentPlayers.forEach(p => {
            lastScores[p.id] = p.score;
        });
        console.log('Final scores after round:', lastScores);

        // --- Check for Session Win Condition ---
        // Use the updated scores directly from the players array or lastScores map
        const scores = Object.values(lastScores).sort((a, b) => b - a); // Sort scores descending
        const highestScore = scores[0] ?? 0;

        if (isSessionWon(scores, currentPlayers.length)) {
            gameState = 'SessionOver';
            console.log(`Session Over! Player with score ${highestScore} wins the game! (Target was ${sessionTargetScore(currentPlayers.length)}, scores: ${scores.join(', ')})`);
            // Draw the final frame *before* the Session Over screen
            drawRunningGameScreen(context, currentPlayers);
            // Draw Session Over screen immediately after state change
            drawGameState(context, currentPlayers);
        } else {
            gameState = 'GameOver';
            console.log('Round Over! Starting next round setup. (Scores: ', lastScores, ')');
            // Draw the final frame *before* the Game Over screen
            drawRunningGameScreen(context, currentPlayers);
            // Draw Game Over screen immediately after state change
            drawGameState(context, currentPlayers);
        }
    }

    // The round-end branch above flips gameState away from 'Running'.
    return gameState === 'Running';
}

function gameLoop(timestamp: number, context: CanvasRenderingContext2D, currentPlayers: Player[] | null) {
    // --- Pause Check ---
    if (gameState === 'Paused') {
        // If paused, just request the next frame without updating or drawing over the pause screen
        lastFrameTimestamp = timestamp; // Don't accumulate time while paused
        requestAnimationFrame((ts) => gameLoop(ts, context, players));
        return; // Skip the rest of the loop
    }

    // --- The arena the simulation and the renderer both use ---
    const arena = getArena(context.canvas);

    // Initialize spawn timer on first frame if needed
    if (lastPowerupSpawnTime === 0 && gameState === 'Running') {
        lastPowerupSpawnTime = timestamp;
    }

    // --- Handle Powerup Lifetimes (Arcade Mode Only) ---
    if (gameState === 'Running' && selectedGameMode === 'Arcade') {
        const now = performance.now(); // Use consistent time source
        const previousCount = activePowerups.length;
        activePowerups = activePowerups.filter(powerup =>
            now - powerup.createdAt < POWERUP_CONSTANTS.DEFAULT_LIFETIME_MS
        );
        if (activePowerups.length < previousCount) {
            console.log(`Despawned ${previousCount - activePowerups.length} powerup(s) due to lifetime.`);
        }
    }

    // --- Spawn Powerups (Arcade Mode Only) ---
    if (gameState === 'Running' && selectedGameMode === 'Arcade') {
        // Use timestamp consistently
        if (timestamp - lastPowerupSpawnTime > POWERUP_SPAWN_INTERVAL) {
            spawnPowerup(context);
            lastPowerupSpawnTime = timestamp; // Reset timer using the current frame timestamp
        }
    }

    // --- Update (only if running) ---
    if (gameState === 'Running' && currentPlayers) {
        // Advance the simulation in fixed steps to match elapsed real time.
        const elapsed = lastFrameTimestamp === null ? FIXED_STEP_MS : timestamp - lastFrameTimestamp;
        simulationAccumulator += Math.min(Math.max(elapsed, 0), FIXED_STEP_MS * MAX_STEPS_PER_FRAME);

        let steps = 0;
        while (simulationAccumulator >= FIXED_STEP_MS && steps < MAX_STEPS_PER_FRAME) {
            simulationAccumulator -= FIXED_STEP_MS;
            steps++;
            if (!stepSimulation(context, currentPlayers, arena)) {
                simulationAccumulator = 0; // Round is over; stop stepping
                break;
            }
        }

        // --- Draw Running Game Screen (Only if still Running) ---
        // The round-end branch draws its own final frame plus the overlay.
        if (gameState === 'Running') {
            drawRunningGameScreen(context, currentPlayers);
        }
    }
    lastFrameTimestamp = timestamp;

    // --- Draw (General - Now mostly handled by state-specific calls) ---
    // The main game elements are drawn above IF the state is Running.
    // Overlays/Menus for other states (WaitingToStart, Paused, GameOver, SessionOver)
    // are drawn via direct calls to drawGameState() when those states are entered
    // or initially on load.

    // The menu animates (drifting trails, hover states), so redraw it every frame.
    if (gameState === 'WaitingToStart') {
        drawGameState(context, currentPlayers);
    }

    // Request the next frame
    requestAnimationFrame((ts) => gameLoop(ts, context, players));
}

// --- Function to draw the persistent leaderboard --- 
function drawLeaderboard(ctx: CanvasRenderingContext2D, players: Player[]) {
    // --- Use client dimensions for CSS layout --- 
    const canvasWidth_css = ctx.canvas.clientWidth; // Use clientWidth
    const canvasHeight_css = ctx.canvas.clientHeight; // Use clientHeight
    const leaderboardWidth_css = 250; 
    const padding_css = 15;
    const leaderboardX_css = canvasWidth_css - leaderboardWidth_css - padding_css; 
    const leaderboardY_css = padding_css;
    const leaderboardHeight_css = canvasHeight_css - 2 * padding_css; 
    const lineHeight_css = 30; 
    const titleFontSize_css = 24; 
    const scoreFontSize_css = 20; 
    const defaultFont = "'Poppins', sans-serif"; // Define font family

    // --- Calculate scaled values ---
    const leaderboardX_scaled = leaderboardX_css * dpi;
    const leaderboardY_scaled = leaderboardY_css * dpi;
    const leaderboardWidth_scaled = leaderboardWidth_css * dpi;
    const leaderboardHeight_scaled = leaderboardHeight_css * dpi;
    const padding_scaled = padding_css * dpi;
    const lineHeight_scaled = lineHeight_css * dpi;
    const titleFontSize_scaled = titleFontSize_css * dpi;
    const scoreFontSize_scaled = scoreFontSize_css * dpi;
    const borderRadius_scaled = 10 * dpi;
    const insetBorderRadius_scaled = 9 * dpi;

    // Draw semi-transparent background gradient
    const previousAlpha = ctx.globalAlpha;
    ctx.globalAlpha = 0.75; // Slightly more opaque
    const bgGradient = ctx.createLinearGradient(leaderboardX_scaled, leaderboardY_scaled, leaderboardX_scaled, leaderboardY_scaled + leaderboardHeight_scaled);
    bgGradient.addColorStop(0, '#3a3a3a'); 
    bgGradient.addColorStop(1, '#1a1a1a'); 
    ctx.fillStyle = bgGradient;
    drawRoundedRect(ctx, leaderboardX_scaled, leaderboardY_scaled, leaderboardWidth_scaled, leaderboardHeight_scaled, borderRadius_scaled);
    ctx.fill();

    // Add a subtle inner border/highlight
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)'; 
    // --- Scale Line Width & coords --- 
    ctx.lineWidth = 1 * dpi;
    drawRoundedRect(ctx, leaderboardX_scaled + 1 * dpi, leaderboardY_scaled + 1 * dpi, leaderboardWidth_scaled - 2 * dpi, leaderboardHeight_scaled - 2 * dpi, insetBorderRadius_scaled); // Scale inset border
    ctx.stroke();

    ctx.globalAlpha = previousAlpha; // Restore alpha before text

    // Draw Title
    ctx.fillStyle = '#ffffff'; // White title
    // --- Scale Font Size & Position --- 
    ctx.font = `bold ${titleFontSize_scaled}px ${defaultFont}`; 
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top'; // Align text from the top
    const titleX_scaled = leaderboardX_scaled + leaderboardWidth_scaled / 2;
    const titleY_scaled = leaderboardY_scaled + padding_scaled;
    ctx.fillText('Scores', titleX_scaled, titleY_scaled);

    // The target moves with the player count, so spell it out.
    if (players.length > 1) {
        ctx.fillStyle = '#9a9a9a';
        ctx.font = `${13 * dpi}px ${defaultFont}`;
        ctx.fillText(`first to ${sessionTargetScore(players.length)}`, titleX_scaled, titleY_scaled + titleFontSize_scaled + 2 * dpi);
    }

    // Sort players by score (highest first)
    const sortedPlayers = [...players].sort((a, b) => b.score - a.score);

    // Draw Scores
    // --- Scale Font Size & Position --- 
    ctx.font = `bold ${scoreFontSize_scaled}px ${defaultFont}`; 
    ctx.textAlign = 'left';
    const scoreStartX_scaled = leaderboardX_scaled + padding_scaled + 10 * dpi; // Scale indent
    let currentY_scaled = titleY_scaled + titleFontSize_scaled + padding_scaled * 1.5; // Start below title (scaled)

    for (let i = 0; i < sortedPlayers.length; i++) {
        const player = sortedPlayers[i];
        if (!player) continue; // Safety check
        // --- Check against scaled height --- 
        if (currentY_scaled + scoreFontSize_scaled > leaderboardY_scaled + leaderboardHeight_scaled - padding_scaled) {
            break; // Stop if we run out of space
        }
        // Use player color
        ctx.fillStyle = player.color;
        const scoreText = `${player.name}: ${player.score}`; // Use name instead of P<id>
        // --- Draw at scaled position --- 
        ctx.fillText(scoreText, scoreStartX_scaled, currentY_scaled);

        // Clear shadow for next entry (No longer strictly necessary but harmless)
        ctx.shadowColor = 'transparent';
        ctx.shadowBlur = 0;
        
        currentY_scaled += lineHeight_scaled; // Increment scaled Y
    }
    // Reset alignment/baseline if needed elsewhere
    ctx.textAlign = 'center'; 
    ctx.textBaseline = 'middle'; 
}

// --- Helper Function for Rounded Rectangles ---
function drawRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number) {
    if (width < 2 * radius) radius = width / 2;
    if (height < 2 * radius) radius = height / 2;
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + width, y, x + width, y + height, radius);
    ctx.arcTo(x + width, y + height, x, y + height, radius);
    ctx.arcTo(x, y + height, x, y, radius);
    ctx.arcTo(x, y, x + width, y, radius);
    ctx.closePath();
}

// --- Helper to draw the current game screen (used by Running and Paused states) ---
function drawRunningGameScreen(context: CanvasRenderingContext2D, currentPlayers: Player[] | null) {
    // --- Use client dimensions for CSS layout ---
    const canvasWidth_css = context.canvas.clientWidth; // Use clientWidth
    const canvasHeight_css = context.canvas.clientHeight; // Use clientHeight
    const arena = getArena(context.canvas);

    // Draw Background Gradient (full canvas, in device pixels)
    const gradient = context.createLinearGradient(0, 0, 0, canvasHeight_css * dpi);
    gradient.addColorStop(0, '#1a0a2a');
    gradient.addColorStop(1, '#0a0a0a');
    context.fillStyle = gradient;
    context.fillRect(0, 0, canvasWidth_css * dpi, canvasHeight_css * dpi);

    // --- Everything below is drawn in game (CSS pixel) coordinates ---
    // Scaling the context here is what keeps the visible arena identical to the
    // arena checkCollisions() uses. Drawing the border scaled while drawing the
    // players unscaled is what used to put an invisible wall halfway across the
    // screen on Retina displays.
    context.save();
    context.scale(dpi, dpi);

    // Draw Playable Area Border - the stroke sits just inside the wall, so its
    // outer edge is exactly the boundary a player dies on.
    context.strokeStyle = 'rgba(200, 200, 200, 0.5)';
    context.lineWidth = 2;
    context.strokeRect(1, 1, arena.width - 2, arena.height - 2);

    // Draw Trails
    if (currentPlayers) {
        for (const player of currentPlayers) {
            drawTrail(context, player);
        }
    }

    // Draw Powerups (always draw if they exist, even if paused)
    // This ensures they don't disappear when pausing
    for (const powerup of activePowerups) {
        drawPowerup(context, powerup);
    }

    // Draw Player Heads
    if (currentPlayers) {
        for (const player of currentPlayers) {
            if (player.isAlive) {
                drawPlayer(context, player);
            }
        }
    }

    if (debugOverlay) {
        drawDebugOverlay(context, currentPlayers, arena);
    }

    context.restore();

    // Draw Leaderboard (always draw)
    // drawLeaderboard now handles its own scaling
    drawLeaderboard(context, players);
}

// --- Debug Overlay (F2) ---
// Draws exactly what the collision code sees: the arena walls and every
// hitbox. If something on screen disagrees with this overlay, the bug is a
// coordinate-space mismatch.
function drawDebugOverlay(context: CanvasRenderingContext2D, currentPlayers: Player[] | null, arena: Arena) {
    context.save();

    // Collision boundary
    context.strokeStyle = 'rgba(255, 0, 0, 0.9)';
    context.lineWidth = 1;
    context.strokeRect(0, 0, arena.width, arena.height);

    if (currentPlayers) {
        for (const player of currentPlayers) {
            // Trail hitboxes (sampled, so this stays cheap)
            context.strokeStyle = 'rgba(255, 0, 0, 0.25)';
            context.beginPath();
            for (let i = 0; i < player.path.length; i += 6) {
                const point = player.path[i];
                if (!point) continue;
                const r = point.r + player.radius;
                context.moveTo(point.x + r, point.y);
                context.arc(point.x, point.y, r, 0, Math.PI * 2);
            }
            context.stroke();

            if (!player.isAlive) continue;

            // The band of trail behind the head that can't kill its owner
            context.strokeStyle = 'rgba(0, 255, 255, 0.8)';
            context.beginPath();
            context.arc(player.x, player.y, player.radius, 0, Math.PI * 2);
            context.stroke();
        }
    }

    // Live readout
    context.fillStyle = 'rgba(255, 255, 255, 0.85)';
    context.font = "12px 'Poppins', monospace";
    context.textAlign = 'left';
    context.textBaseline = 'top';
    const lines = [
        `arena ${arena.width.toFixed(0)}x${arena.height.toFixed(0)} css px | dpr ${dpi} | canvas ${context.canvas.width}x${context.canvas.height}`,
        ...(currentPlayers ?? []).map(p =>
            `P${p.id} ${p.name}${p.isAlive ? '' : ' (out)'} (${p.x.toFixed(0)}, ${p.y.toFixed(0)}) trail=${getTrailRadius(p).toFixed(1)} pts=${p.path.length} ${Object.keys(p.activeEffects).join(',')}`
        ),
        ...deathLog.slice(-3).map(d => `died: ${d.name} ${d.cause}${d.edge ? ' ' + d.edge : ''} @(${d.x}, ${d.y})`),
    ];
    lines.forEach((line, i) => context.fillText(line, 6, 6 + i * 14));

    context.restore();
}

// --- Draw Game State Function ---
// ============================================================================
// Main menu rendering. Everything below is laid out in CSS pixels and scaled
// by `dpi` at draw time, so the same numbers work on any display.
// ============================================================================

// Pointer position in *scaled* canvas coordinates, so hover can be tested
// against the same rectangles the click handler uses. Null until the mouse moves.
let menuPointer: { x: number; y: number } | null = null;

const MENU_PLAYER_COLORS = ['#ff4d4d', '#4dff4d', '#ff4dff', '#4dffff'];

/** Turns a raw key name into something that fits on a keycap. */
function keyCapLabel(key: string): string {
    const glyphs: { [k: string]: string } = {
        arrowleft: '←', arrowright: '→', arrowup: '↑', arrowdown: '↓',
        ' ': 'SPACE', space: 'SPACE', escape: 'ESC', enter: '⏎', tab: 'TAB',
        shift: '⇧', control: 'CTRL', alt: 'ALT', meta: '⌘', backspace: '⌫',
    };
    const lower = key.toLowerCase();
    return glyphs[lower] ?? key.toUpperCase();
}

function pointerInside(x: number, y: number, w: number, h: number): boolean {
    if (!menuPointer) return false;
    return menuPointer.x >= x && menuPointer.x <= x + w && menuPointer.y >= y && menuPointer.y <= y + h;
}

/** Rounded rect fill + stroke in one go, with an optional glow. */
function drawPanel(
    ctx: CanvasRenderingContext2D,
    x: number, y: number, w: number, h: number, r: number,
    fill: string | CanvasGradient | null,
    stroke: string | null,
    lineWidth = 1,
    glow?: { color: string; blur: number },
) {
    ctx.save();
    if (fill) {
        if (glow) { ctx.shadowColor = glow.color; ctx.shadowBlur = glow.blur; }
        ctx.fillStyle = fill;
        drawRoundedRect(ctx, x, y, w, h, r);
        ctx.fill();
        ctx.shadowBlur = 0;
    }
    if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = lineWidth;
        drawRoundedRect(ctx, x + lineWidth / 2, y + lineWidth / 2, w - lineWidth, h - lineWidth, Math.max(0, r - lineWidth / 2));
        ctx.stroke();
    }
    ctx.restore();
}

/** Sets ctx.letterSpacing where the browser supports it. */
function setLetterSpacing(ctx: CanvasRenderingContext2D, value: string) {
    (ctx as unknown as { letterSpacing: string }).letterSpacing = value;
}

/** The drifting neon curves behind the menu — a calm echo of the game itself. */
function drawMenuBackdrop(ctx: CanvasRenderingContext2D, w: number, h: number, t: number) {
    const W = w * dpi;
    const H = h * dpi;

    ctx.clearRect(0, 0, W, H);
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#150a26');
    bg.addColorStop(0.55, '#0c0718');
    bg.addColorStop(1, '#050409');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Two soft colour washes so the background isn't flat.
    const washes: { x: number; y: number; r: number; color: string }[] = [
        { x: W * 0.2, y: H * 0.12, r: Math.max(W, H) * 0.55, color: 'rgba(150, 60, 255, 0.20)' },
        { x: W * 0.85, y: H * 0.9, r: Math.max(W, H) * 0.5, color: 'rgba(0, 200, 255, 0.14)' },
    ];
    for (const wash of washes) {
        const g = ctx.createRadialGradient(wash.x, wash.y, 0, wash.x, wash.y, wash.r);
        g.addColorStop(0, wash.color);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);
    }

    // Slowly drifting trails, one per player colour.
    ctx.save();
    ctx.lineCap = 'round';
    MENU_PLAYER_COLORS.forEach((color, i) => {
        const phase = t * 0.00006 * (1 + i * 0.35) + i * 1.9;
        const amp = H * (0.10 + i * 0.03);
        const baseY = H * (0.2 + i * 0.2);
        ctx.beginPath();
        for (let px = -20; px <= W + 20; px += Math.max(8, W / 90)) {
            const k = px / W;
            const y = baseY
                + Math.sin(k * 3.1 + phase) * amp
                + Math.sin(k * 7.3 - phase * 1.7) * amp * 0.3;
            if (px <= -20) ctx.moveTo(px, y); else ctx.lineTo(px, y);
        }
        ctx.globalAlpha = 0.16;
        ctx.strokeStyle = color;
        ctx.shadowColor = color;
        ctx.shadowBlur = 18 * dpi;
        ctx.lineWidth = 2.5 * dpi;
        ctx.stroke();
    });
    ctx.restore();

    // Vignette to push the edges back and keep focus on the panel.
    const vig = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.25, W / 2, H / 2, Math.max(W, H) * 0.75);
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, 'rgba(0,0,0,0.75)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, W, H);
}

function drawMenuScreen(
    context: CanvasRenderingContext2D,
    currentControls: { [id: number]: { left: string; right: string } },
    font: string,
) {
    const w = context.canvas.clientWidth;
    const h = context.canvas.clientHeight;
    const cx = w / 2;
    const t = performance.now();

    modeButtons = [];
    keyBindButtons = [];
    playerCountButtons = [];

    drawMenuBackdrop(context, w, h, t);

    // --- Vertical budget: shrink everything uniformly on short windows ---
    const rows = selectedPlayerCount;
    const legendBlock = selectedGameMode === 'Arcade' ? 34 : 0;
    const naturalHeight = 110 /* title + subtitle */ + 70 /* stepper */ + 98 /* modes */ + legendBlock
        + 24 /* controls header */ + rows * 46 + 56 /* prompt + padding */;
    const u = Math.min(1, Math.max(0.55, (h - 32) / naturalHeight), w / 560);

    // The controls block lines up with the pair of mode cards above it.
    const panelW = 442 * u;
    const panelX = cx - panelW / 2;
    const padX = 16 * u;

    const contentH = naturalHeight * u;
    let y = Math.max(20 * u, (h - contentH) / 2); // running cursor, CSS pixels

    // ---------------------------------------------------------------- Title
    const titleSize = 54 * u;
    context.save();
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.font = `bold ${titleSize * dpi}px ${font}`;
    setLetterSpacing(context, `${2 * u * dpi}px`);
    const titleY = y + titleSize * 0.62;
    const titleGrad = context.createLinearGradient((cx - 220 * u) * dpi, 0, (cx + 220 * u) * dpi, 0);
    titleGrad.addColorStop(0, '#ff6ec7');
    titleGrad.addColorStop(0.5, '#ffffff');
    titleGrad.addColorStop(1, '#5ad1ff');
    context.shadowColor = 'rgba(255, 110, 199, 0.55)';
    context.shadowBlur = 28 * u * dpi;
    context.fillStyle = titleGrad;
    context.fillText('CURVE CHAOS', cx * dpi, titleY * dpi);
    context.shadowBlur = 0;
    setLetterSpacing(context, '0px');
    context.restore();
    y = titleY + titleSize * 0.55 + 16 * u;

    // Subtitle
    context.save();
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.font = `${13 * u * dpi}px ${font}`;
    setLetterSpacing(context, `${4 * u * dpi}px`);
    context.fillStyle = 'rgba(255,255,255,0.42)';
    context.fillText('S E L E C T   G A M E   M O D E', cx * dpi, y * dpi);
    setLetterSpacing(context, '0px');
    context.restore();
    y += 30 * u;

    // ------------------------------------------------------- Player stepper
    const stepH = 44 * u;
    const stepW = 250 * u;
    const stepX = cx - stepW / 2;
    const stepY = y;
    drawPanel(context, stepX * dpi, stepY * dpi, stepW * dpi, stepH * dpi, (stepH / 2) * dpi,
        'rgba(255,255,255,0.05)', 'rgba(255,255,255,0.12)', 1 * dpi);

    const circleR = 15 * u;
    const stepButtons: { action: 'decrease' | 'increase'; cx: number; label: string; enabled: boolean }[] = [
        { action: 'decrease', cx: stepX + 6 * u + circleR, label: '−', enabled: selectedPlayerCount > 1 },
        { action: 'increase', cx: stepX + stepW - 6 * u - circleR, label: '+', enabled: selectedPlayerCount < 4 },
    ];
    for (const btn of stepButtons) {
        const bx = (btn.cx - circleR) * dpi;
        const by = (stepY + stepH / 2 - circleR) * dpi;
        const size = circleR * 2 * dpi;
        const hover = btn.enabled && pointerInside(bx, by, size, size);
        drawPanel(context, bx, by, size, size, circleR * dpi,
            hover ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.09)',
            hover ? 'rgba(255,255,255,0.5)' : 'rgba(255,255,255,0.16)', 1 * dpi);
        context.save();
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        context.font = `bold ${20 * u * dpi}px ${font}`;
        context.fillStyle = btn.enabled ? (hover ? '#ffffff' : 'rgba(255,255,255,0.8)') : 'rgba(255,255,255,0.25)';
        context.fillText(btn.label, btn.cx * dpi, (stepY + stepH / 2 + 1 * u) * dpi);
        context.restore();
        playerCountButtons.push({ x: bx, y: by, width: size, height: size, action: btn.action, text: btn.label });
    }

    context.save();
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.font = `bold ${19 * u * dpi}px ${font}`;
    context.fillStyle = '#ffffff';
    const countText = `${selectedPlayerCount}`;
    const labelText = selectedPlayerCount === 1 ? ' PLAYER' : ' PLAYERS';
    context.font = `bold ${19 * u * dpi}px ${font}`;
    const countW = context.measureText(countText).width;
    context.font = `${13 * u * dpi}px ${font}`;
    setLetterSpacing(context, `${2 * u * dpi}px`);
    const labelW = context.measureText(labelText).width;
    setLetterSpacing(context, '0px');
    const groupStart = cx * dpi - (countW + labelW) / 2;
    context.textAlign = 'left';
    context.font = `bold ${19 * u * dpi}px ${font}`;
    context.fillStyle = '#ffffff';
    context.fillText(countText, groupStart, (stepY + stepH / 2) * dpi);
    context.font = `${13 * u * dpi}px ${font}`;
    setLetterSpacing(context, `${2 * u * dpi}px`);
    context.fillStyle = 'rgba(255,255,255,0.5)';
    context.fillText(labelText, groupStart + countW, (stepY + stepH / 2 + 1 * u) * dpi);
    setLetterSpacing(context, '0px');
    context.restore();

    y += stepH + 26 * u;

    // ---------------------------------------------------------- Mode cards
    const cardW = 210 * u;
    const cardH = 78 * u;
    const cardGap = 22 * u;
    const cardsX = cx - (cardW * 2 + cardGap) / 2;
    const cardY = y;
    const cardR = 18 * u;

    const modeCards = [
        { mode: 'Classic' as GameMode, icon: '🏛️', title: 'CLASSIC', sub: 'pure lines, no mercy', accent: '#5ad1ff' },
        { mode: 'Arcade' as GameMode, icon: '👾', title: 'ARCADE', sub: 'powerups & chaos', accent: '#ff6ec7' },
    ];

    modeCards.forEach((card, i) => {
        const x = cardsX + i * (cardW + cardGap);
        const sx = x * dpi, sy = cardY * dpi, sw = cardW * dpi, sh = cardH * dpi;
        const selected = selectedGameMode === card.mode;
        const hover = pointerInside(sx, sy, sw, sh);

        const grad = context.createLinearGradient(sx, sy, sx, sy + sh);
        if (selected) {
            grad.addColorStop(0, hexToRgba(card.accent, 0.34));
            grad.addColorStop(1, hexToRgba(card.accent, 0.10));
        } else if (hover) {
            grad.addColorStop(0, 'rgba(255,255,255,0.12)');
            grad.addColorStop(1, 'rgba(255,255,255,0.05)');
        } else {
            grad.addColorStop(0, 'rgba(255,255,255,0.07)');
            grad.addColorStop(1, 'rgba(255,255,255,0.03)');
        }
        drawPanel(context, sx, sy, sw, sh, cardR, grad,
            selected ? card.accent : (hover ? 'rgba(255,255,255,0.32)' : 'rgba(255,255,255,0.12)'),
            (selected ? 2 : 1) * dpi,
            selected ? { color: hexToRgba(card.accent, 0.55), blur: 26 * u * dpi } : undefined);

        // Icon
        context.save();
        context.textAlign = 'left';
        context.textBaseline = 'middle';
        context.font = `${26 * u * dpi}px ${font}`;
        context.globalAlpha = selected ? 1 : 0.75;
        context.fillText(card.icon, sx + 20 * u * dpi, sy + sh / 2);
        context.globalAlpha = 1;

        const textX = sx + 60 * u * dpi;
        context.font = `bold ${21 * u * dpi}px ${font}`;
        setLetterSpacing(context, `${1 * u * dpi}px`);
        context.fillStyle = selected ? '#ffffff' : 'rgba(255,255,255,0.78)';
        context.fillText(card.title, textX, sy + sh / 2 - 11 * u * dpi);
        setLetterSpacing(context, '0px');
        context.font = `${12 * u * dpi}px ${font}`;
        context.fillStyle = selected ? hexToRgba(card.accent, 0.95) : 'rgba(255,255,255,0.38)';
        context.fillText(card.sub, textX, sy + sh / 2 + 12 * u * dpi);
        context.restore();

        modeButtons.push({ x: sx, y: sy, width: sw, height: sh, text: card.title, mode: card.mode, radius: cardR });
    });

    y += cardH + 20 * u;

    // ------------------------------------------- Powerup legend (Arcade only)
    if (selectedGameMode === 'Arcade') {
        const legend: { kind: PowerupKind; text: string }[] = [
            { kind: 'good', text: 'helps you' },
            { kind: 'bad', text: 'hurts you' },
            { kind: 'wild', text: 'wildcard' },
        ];
        const iconR = 8 * u;
        const gap = 24 * u;
        context.save();
        context.font = `${13 * u * dpi}px ${font}`;
        context.textAlign = 'left';
        context.textBaseline = 'middle';
        const widths = legend.map(item => iconR * 2 + 7 * u + context.measureText(item.text).width / dpi);
        const total = widths.reduce((a, b) => a + b, 0) + gap * (legend.length - 1);
        let lx = cx - total / 2;
        for (let i = 0; i < legend.length; i++) {
            const item = legend[i]!;
            drawKindBadge(context, (lx + iconR) * dpi, y * dpi, iconR * dpi, item.kind);
            context.fillStyle = 'rgba(255,255,255,0.45)';
            context.fillText(item.text, (lx + iconR * 2 + 7 * u) * dpi, y * dpi);
            lx += widths[i]! + gap;
        }
        context.restore();
        y += 28 * u;
    }

    // ------------------------------------------------------------- Controls
    context.save();
    context.textAlign = 'left';
    context.textBaseline = 'middle';
    context.font = `${11 * u * dpi}px ${font}`;
    setLetterSpacing(context, `${3 * u * dpi}px`);
    context.fillStyle = 'rgba(255,255,255,0.35)';
    context.fillText('CONTROLS', (panelX + padX) * dpi, y * dpi);
    setLetterSpacing(context, '0px');
    context.restore();

    // Hairline to the right of the label.
    context.save();
    context.strokeStyle = 'rgba(255,255,255,0.10)';
    context.lineWidth = 1 * dpi;
    context.beginPath();
    context.moveTo((panelX + padX + 78 * u) * dpi, y * dpi);
    context.lineTo((panelX + panelW - padX) * dpi, y * dpi);
    context.stroke();
    context.restore();

    y += 24 * u;

    const rowH = 40 * u;
    const rowGap = 6 * u;
    const capH = 30 * u;
    const capR = 8 * u;
    const capFont = `bold ${14 * u * dpi}px ${font}`;

    for (let i = 1; i <= selectedPlayerCount; i++) {
        const control = currentControls[i];
        if (!control) continue;
        const rowY = y + (i - 1) * (rowH + rowGap);
        const rowMidY = rowY + rowH / 2;
        const color = MENU_PLAYER_COLORS[i - 1] || '#ffffff';

        drawPanel(context, panelX * dpi, rowY * dpi,
            panelW * dpi, rowH * dpi, 12 * u * dpi,
            'rgba(255,255,255,0.035)', 'rgba(255,255,255,0.07)', 1 * dpi);

        // Colour chip with a matching glow.
        context.save();
        context.fillStyle = color;
        context.shadowColor = color;
        context.shadowBlur = 12 * u * dpi;
        const chipW = 5 * u, chipH = 18 * u;
        drawRoundedRect(context, (panelX + padX) * dpi, (rowMidY - chipH / 2) * dpi, chipW * dpi, chipH * dpi, (chipW / 2) * dpi);
        context.fill();
        context.restore();

        // Name
        context.save();
        context.textAlign = 'left';
        context.textBaseline = 'middle';
        context.font = `${16 * u * dpi}px ${font}`;
        context.fillStyle = 'rgba(255,255,255,0.86)';
        context.fillText(playerNames[i] || `Player ${i}`, (panelX + padX + 16 * u) * dpi, rowMidY * dpi, 150 * u * dpi);
        context.restore();

        // Keycaps, right-aligned as one group: ◀ [key]   [key] ▶
        context.font = capFont;
        const leftWaiting = waitingForKeyBinding?.playerId === i && waitingForKeyBinding?.direction === 'left';
        const rightWaiting = waitingForKeyBinding?.playerId === i && waitingForKeyBinding?.direction === 'right';
        const leftText = leftWaiting ? '…' : keyCapLabel(control.left);
        const rightText = rightWaiting ? '…' : keyCapLabel(control.right);
        const capW = (text: string) => Math.max(48 * u, context.measureText(text).width / dpi + 22 * u);
        const leftW = capW(leftText);
        const rightW = capW(rightText);
        const arrowW = 16 * u;
        const innerGap = 8 * u;
        const groupW = arrowW + innerGap + leftW + 12 * u + rightW + innerGap + arrowW;
        let capX = panelX + panelW - padX - groupW;

        const drawArrow = (centerX: number, dir: -1 | 1) => {
            context.save();
            context.fillStyle = 'rgba(255,255,255,0.28)';
            context.beginPath();
            const size = 5 * u * dpi;
            const x0 = centerX * dpi;
            const y0 = rowMidY * dpi;
            context.moveTo(x0 + dir * size, y0);
            context.lineTo(x0 - dir * size, y0 - size);
            context.lineTo(x0 - dir * size, y0 + size);
            context.closePath();
            context.fill();
            context.restore();
        };

        const drawCap = (x: number, width: number, text: string, waiting: boolean, direction: 'left' | 'right') => {
            const sx = x * dpi, sy = (rowMidY - capH / 2) * dpi, sw = width * dpi, sh = capH * dpi;
            const hover = pointerInside(sx, sy, sw, sh);
            const grad = context.createLinearGradient(sx, sy, sx, sy + sh);
            if (waiting) {
                grad.addColorStop(0, 'rgba(255, 205, 90, 0.45)');
                grad.addColorStop(1, 'rgba(255, 170, 40, 0.22)');
            } else if (hover) {
                grad.addColorStop(0, hexToRgba(color, 0.30));
                grad.addColorStop(1, hexToRgba(color, 0.12));
            } else {
                grad.addColorStop(0, 'rgba(255,255,255,0.13)');
                grad.addColorStop(1, 'rgba(255,255,255,0.05)');
            }
            drawPanel(context, sx, sy, sw, sh, capR * dpi, grad,
                waiting ? 'rgba(255, 205, 90, 0.9)' : (hover ? hexToRgba(color, 0.8) : 'rgba(255,255,255,0.18)'),
                1 * dpi,
                waiting ? { color: 'rgba(255,190,60,0.5)', blur: 16 * u * dpi } : undefined);

            context.save();
            context.textAlign = 'center';
            context.textBaseline = 'middle';
            context.font = capFont;
            context.fillStyle = waiting ? '#ffe9b0' : '#ffffff';
            context.fillText(text, sx + sw / 2, rowMidY * dpi);
            context.restore();

            keyBindButtons.push({ x: sx, y: sy, width: sw, height: sh, playerId: i, direction });
        };

        drawArrow(capX + arrowW / 2, -1);
        capX += arrowW + innerGap;
        drawCap(capX, leftW, leftText, leftWaiting, 'left');
        capX += leftW + 12 * u;
        drawCap(capX, rightW, rightText, rightWaiting, 'right');
        capX += rightW + innerGap;
        drawArrow(capX + arrowW / 2, 1);
    }

    y += selectedPlayerCount * (rowH + rowGap) + 20 * u;

    // --------------------------------------------------------------- Prompt
    const promptY = Math.min(Math.max(y + 16 * u, y), h - 34 * u);
    context.save();
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    if (waitingForKeyBinding) {
        context.font = `${16 * u * dpi}px ${font}`;
        context.fillStyle = '#ffd88a';
        const name = playerNames[waitingForKeyBinding.playerId] || `Player ${waitingForKeyBinding.playerId}`;
        context.fillText(`press a key for ${name} ${waitingForKeyBinding.direction}  ·  esc to cancel`, cx * dpi, promptY * dpi);
    } else if (selectedGameMode) {
        const pulse = 0.62 + 0.38 * (0.5 + 0.5 * Math.sin(t * 0.0025));
        context.font = `bold ${15 * u * dpi}px ${font}`;
        setLetterSpacing(context, `${4 * u * dpi}px`);
        context.globalAlpha = pulse;
        context.fillStyle = '#ffffff';
        context.shadowColor = 'rgba(255,255,255,0.45)';
        context.shadowBlur = 14 * u * dpi;
        context.fillText('PRESS SPACE TO START', cx * dpi, promptY * dpi);
        setLetterSpacing(context, '0px');
    } else {
        context.font = `${14 * u * dpi}px ${font}`;
        setLetterSpacing(context, `${2 * u * dpi}px`);
        context.fillStyle = 'rgba(255,255,255,0.34)';
        context.fillText('pick a mode above', cx * dpi, promptY * dpi);
        setLetterSpacing(context, '0px');
    }
    context.restore();

    // Pointer feedback: anything clickable turns the cursor into a hand.
    if (canvas) {
        const overSomething = [...modeButtons, ...keyBindButtons, ...playerCountButtons]
            .some(b => pointerInside(b.x, b.y, b.width, b.height));
        canvas.style.cursor = overSomething ? 'pointer' : 'default';
    }

    context.textAlign = 'left';
    context.textBaseline = 'alphabetic';
    context.lineWidth = 1 * dpi;
}

/** #rrggbb -> rgba() with the given alpha. */
function hexToRgba(hex: string, alpha: number): string {
    const clean = hex.replace('#', '');
    const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean;
    const r = parseInt(full.slice(0, 2), 16);
    const g = parseInt(full.slice(2, 4), 16);
    const b = parseInt(full.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}


function drawGameState(context: CanvasRenderingContext2D, currentPlayers: Player[] | null) {
    // --- Use client dimensions for CSS layout, but scale drawing by DPI --- 
    // const displayWidth / displayHeight: each state block reads them itself now
    // const canvasWidth = context.canvas.width; // Internal width (displayWidth * dpi)
    // const canvasHeight = context.canvas.height; // Internal height (displayHeight * dpi)

    const currentControls = getPlayerControls(); // Get current controls
    const defaultFont = "'Poppins', sans-serif"; // Define font family

    // This function now PRIMARILY handles drawing OVERLAYS or specific state screens,
    // NOT the main running game screen (that's drawRunningGameScreen).

    // Reset button arrays for recalculation (only for WaitingToStart)
    if (gameState === 'WaitingToStart') {
        modeButtons = [];
        keyBindButtons = []; 
        playerCountButtons = []; // Reset player count buttons too
        // --- Button Calculation moved inside WaitingToStart block ---
        // No separate calculateButtonLayout needed for this screen anymore
    }

    context.textAlign = 'center';
    context.textBaseline = 'middle'; 


    // REMOVED: Clear canvas before drawing states (except for Running/Paused which draw their own background)
    // if (gameState !== 'Running' && gameState !== 'Paused') { ... clearRect and fillRect logic removed ... }

    if (gameState === 'WaitingToStart') {
        drawMenuScreen(context, currentControls, defaultFont);
    } else if (gameState === 'Paused') {
        // 1. Draw the underlying game screen as it was
        // drawRunningGameScreen already handles scaling internally
        drawRunningGameScreen(context, currentPlayers);

        // 2. Draw the semi-transparent overlay
        context.fillStyle = 'rgba(0, 0, 0, 0.7)'; // Make overlay slightly darker
        // Use client dimensions for overlay logic, scale drawing
        const displayWidth = canvas!.clientWidth;
        const displayHeight = canvas!.clientHeight;
        context.fillRect(0, 0, displayWidth * dpi, displayHeight * dpi); // Scale fill rect

        // 3. Draw "Paused" text and resume instruction (Use scaled center)
        const scaledCenterX_scaled = displayWidth / 2 * dpi;
        const scaledCenterY_scaled = displayHeight / 2 * dpi;

        context.fillStyle = 'white';
        // --- Scale Font Size --- 
        context.font = `bold ${60 * dpi}px ${defaultFont}`;
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        context.fillText('Paused', scaledCenterX_scaled, scaledCenterY_scaled - 30 * dpi); // Scale offset

        // --- Scale Font Size & Position --- 
        context.font = ` ${24 * dpi}px ${defaultFont}`;
        context.fillText('Press Space to Resume', scaledCenterX_scaled, scaledCenterY_scaled + 30 * dpi); // Scale offset

    } else if (gameState === 'GameOver') {
        const winner = currentPlayers?.find(p => p.isAlive);
        // --- Define dimensions in CSS pixels --- 
        const boxWidth_css = 350; 
        const boxHeight_css = 180;
        // --- Use client dimensions for CSS centering --- 
        const displayWidth = canvas!.clientWidth; 
        const displayHeight = canvas!.clientHeight;
        const scaledCenterX_css = displayWidth / 2;
        const scaledCenterY_css = displayHeight / 2;
        const boxX_css = scaledCenterX_css - boxWidth_css / 2;
        const boxY_css = scaledCenterY_css - boxHeight_css / 2;

        // --- Calculate scaled values --- 
        const boxX_scaled = boxX_css * dpi;
        const boxY_scaled = boxY_css * dpi;
        const boxWidth_scaled = boxWidth_css * dpi;
        const boxHeight_scaled = boxHeight_css * dpi;
        const boxRadius_scaled = 20 * dpi;
        const scaledCenterX_scaled = scaledCenterX_css * dpi;
        // const scaledCenterY_scaled = scaledCenterY_css * dpi; // No longer used in this block

        // Draw background square with gradient (consistent dark theme)
        const previousAlpha = context.globalAlpha;
        context.globalAlpha = 0.8; // Slightly more opaque popup
        const popupGradient = context.createLinearGradient(boxX_scaled, boxY_scaled, boxX_scaled, boxY_scaled + boxHeight_scaled);
        popupGradient.addColorStop(0, '#4a4a4a'); 
        popupGradient.addColorStop(1, '#2a2a2a'); 
        context.fillStyle = popupGradient;
        drawRoundedRect(context, boxX_scaled, boxY_scaled, boxWidth_scaled, boxHeight_scaled, boxRadius_scaled); 
        context.fill(); 
        context.globalAlpha = previousAlpha;

        // Draw border using winner color (or white for draw)
        context.strokeStyle = winner ? winner.color : '#ffffff';
        // --- Scale Line Width & coords --- 
        const borderWidth_scaled = 4 * dpi;
        context.lineWidth = borderWidth_scaled;
        drawRoundedRect(context, boxX_scaled + borderWidth_scaled / 2, boxY_scaled + borderWidth_scaled / 2, boxWidth_scaled - borderWidth_scaled, boxHeight_scaled - borderWidth_scaled, boxRadius_scaled - borderWidth_scaled / 2); 
        context.stroke();

        // Reset line width for text
        context.lineWidth = 1 * dpi;
        context.fillStyle = 'white'; // Ensure text is white

        context.textBaseline = 'middle';
        context.textAlign = 'center';

        // --- Redefined Layout within the box --- 
        // const topPadding = 20 * dpi; // No longer used
        const konecHryY = boxY_scaled + 45 * dpi; 
        const playAgainY = boxY_scaled + 80 * dpi;
        const winnerY = boxY_scaled + 120 * dpi;
        const exitPromptY = boxY_scaled + boxHeight_scaled - 25 * dpi; // Keep near bottom

        // Draw Game Over text ("Konec Hry!")
        context.font = `bold ${44 * dpi}px ${defaultFont}`;
        context.fillStyle = 'white'; 
        context.fillText('Konec Hry!', scaledCenterX_scaled, konecHryY);

        // Draw Play Again text ("Press Space...")
        context.font = ` ${22 * dpi}px ${defaultFont}`; 
        context.fillStyle = '#ddd';
        context.fillText('Press Space to Play Again', scaledCenterX_scaled, playAgainY); 
        
        // Draw Winner text (or Draw)
        context.font = `bold ${30 * dpi}px ${defaultFont}`; 
        if (winner) {
            context.fillStyle = winner.color; // Use winner color
            context.fillText(`${winner.name} Wins!`, scaledCenterX_scaled, winnerY);
        } else if (currentPlayers && currentPlayers.length > 0) { 
            context.fillStyle = 'white'; // White for draw
            context.fillText('Draw!', scaledCenterX_scaled, winnerY);
        }

        // Draw Exit / Confirmation prompt (Using Escape)
        context.font = ` ${20 * dpi}px ${defaultFont}`; 
        context.fillStyle = '#ccc'; // Slightly dimmer color for this prompt
        const exitPrompt = confirmingExitToMenu 
            ? 'Press Esc again to Confirm Exit' 
            : 'Press Esc for Main Menu';
        context.fillText(exitPrompt, scaledCenterX_scaled, exitPromptY);

    } else if (gameState === 'SessionOver') {
        // --- Background is drawn by drawRunningGameScreen before this state --- 
        // const displayWidth = context.canvas.clientWidth; // Already defined above
        // const displayHeight = context.canvas.clientHeight; // Already defined above

        // --- Session Over Screen (Game End) --- 
        const scores = currentPlayers ? Object.entries(lastScores).sort(([, scoreA], [, scoreB]) => scoreB - scoreA) : [];
        const winnerId = scores.length > 0 ? parseInt(scores[0]![0]) : null;
        const winner = currentPlayers?.find(p => p.id === winnerId);
        
        // --- Define dimensions in CSS pixels --- 
        const boxWidth_css = 400; 
        const boxHeight_css = 220; 
        // --- Use client dimensions for CSS centering --- 
        const displayWidth = canvas!.clientWidth;
        const displayHeight = canvas!.clientHeight;
        const scaledCenterX_css = displayWidth / 2;
        const scaledCenterY_css = displayHeight / 2;
        const boxX_css = scaledCenterX_css - boxWidth_css / 2;
        const boxY_css = scaledCenterY_css - boxHeight_css / 2;

        // --- Calculate scaled values --- 
        const boxX_scaled = boxX_css * dpi;
        const boxY_scaled = boxY_css * dpi;
        const boxWidth_scaled = boxWidth_css * dpi;
        const boxHeight_scaled = boxHeight_css * dpi;
        const boxRadius_scaled = 20 * dpi;
        const scaledCenterX_scaled = scaledCenterX_css * dpi;
        // const scaledCenterY_scaled = scaledCenterY_css * dpi; // Not needed below

        // Draw background square using gradient (consistent dark theme)
        const previousAlpha = context.globalAlpha;
        context.globalAlpha = 0.8;
        const popupGradient = context.createLinearGradient(boxX_scaled, boxY_scaled, boxX_scaled, boxY_scaled + boxHeight_scaled);
        popupGradient.addColorStop(0, '#4a4a4a'); 
        popupGradient.addColorStop(1, '#2a2a2a'); 
        context.fillStyle = popupGradient;
        drawRoundedRect(context, boxX_scaled, boxY_scaled, boxWidth_scaled, boxHeight_scaled, boxRadius_scaled);
        context.fill(); 
        context.globalAlpha = previousAlpha;

        // Draw border using winner color (or white if no winner somehow)
        context.strokeStyle = winner ? winner.color : '#ffffff';
        // --- Scale Line Width & coords --- 
        const borderWidth_scaled = 4 * dpi;
        context.lineWidth = borderWidth_scaled; 
        drawRoundedRect(context, boxX_scaled + borderWidth_scaled / 2, boxY_scaled + borderWidth_scaled / 2, boxWidth_scaled - borderWidth_scaled, boxHeight_scaled - borderWidth_scaled, boxRadius_scaled - borderWidth_scaled / 2); 
        context.stroke();

        // Reset line width for text
        context.lineWidth = 1 * dpi;
        context.fillStyle = 'white';

        context.textBaseline = 'middle';
        context.textAlign = 'center';

        // Draw Game Over text
         // --- Scale Font Size & Position --- 
        context.font = `bold ${48 * dpi}px ${defaultFont}`; 
        context.fillText('Game Over!', scaledCenterX_scaled, boxY_scaled + 40 * dpi); // Scale offset

        // Draw Winner text
         // --- Scale Font Size & Position --- 
        context.font = `bold ${32 * dpi}px ${defaultFont}`; 
        if (winner) {
            context.fillStyle = 'white'; 
            context.fillText(`${winner.name} Wins the Game!`, scaledCenterX_scaled, boxY_scaled + 95 * dpi); // Adjusted offset
        } else {
             context.fillStyle = 'white';
             context.fillText('Session Complete!', scaledCenterX_scaled, boxY_scaled + 95 * dpi); // Adjusted offset
        }

        // Draw Exit / Confirmation prompt (Using Escape)
         // --- Scale Font Size & Position --- 
        context.font = ` ${20 * dpi}px ${defaultFont}`; 
        context.fillStyle = '#ddd';
        const exitPromptSession = confirmingExitToMenu 
            ? 'Press Esc again to Confirm Exit' 
            : 'Press Esc for Main Menu';
        context.fillText(exitPromptSession, scaledCenterX_scaled, boxY_scaled + boxHeight_scaled - 25 * dpi); // Scale offset
    
    } else if (gameState === 'ReadyToStartRound') {
        // --- Draw the initialized game screen (players ready) --- 
        drawRunningGameScreen(context, currentPlayers);

        // --- Draw "Press Space to Start" overlay --- 
        const displayWidth = context.canvas.clientWidth; // CSS width
        const displayHeight = context.canvas.clientHeight; // CSS height
        const scaledCenterX_scaled = displayWidth / 2 * dpi;
        const scaledCenterY_scaled = displayHeight / 2 * dpi;
        const defaultFont = "'Poppins', sans-serif";

        // Semi-transparent overlay (optional, can make text clearer)
        // context.fillStyle = 'rgba(0, 0, 0, 0.4)';
        // context.fillRect(0, 0, displayWidth * dpi, displayHeight * dpi);

        // Text styling
        context.fillStyle = 'white';
        context.font = `bold ${48 * dpi}px ${defaultFont}`;
        context.textAlign = 'center';
        context.textBaseline = 'middle';

        // Draw the prompt
        context.fillText('Press Space to Start', scaledCenterX_scaled, scaledCenterY_scaled); // Centered
    }

    // Reset baseline and fillStyle after drawing state text
    context.textBaseline = 'alphabetic'; 
    context.fillStyle = 'black'; 
}

// --- Test / Debug Hook ---
// Exposes the state the simulation actually uses, so automated tests (and the
// browser console) can check that what is drawn matches what kills you.
declare global {
    interface Window {
        curveChaos: {
            getState: () => GameState;
            getArena: () => Arena;
            getDpi: () => number;
            getPlayers: () => Player[];
            getDeaths: () => DeathRecord[];
            getPowerups: () => Powerup[];
            setDebugOverlay: (on: boolean) => void;
            start: (mode: GameMode, playerCount: number) => void;
        };
    }
}

window.curveChaos = {
    getState: () => gameState,
    getArena: () => getArena(canvas),
    getDpi: () => dpi,
    getPlayers: () => players,
    getDeaths: () => deathLog,
    getPowerups: () => activePowerups,
    setDebugOverlay: (on: boolean) => {
        debugOverlay = on;
        setVerboseLogging(on);
    },
    start: (mode: GameMode, playerCount: number) => {
        selectedGameMode = mode;
        selectedPlayerCount = playerCount;
        assignInitialPlayerNames(playerCount);
        lastScores = {};
        deathLog.length = 0;
        players = initializeGame(canvas, playerCount, lastScores);
        gameState = 'Running';
    },
};

// --- Start Game ---
resizeCanvas(); // Initial sizing of the canvas
assignInitialPlayerNames(selectedPlayerCount); // Assign initial names based on loaded/default count
// Initial draw of the WaitingToStart screen
if (gameState === 'WaitingToStart' && ctx) {
    drawGameState(ctx, players);
}
console.log('Game ready. Initial state:', gameState);
console.log('Starting game loop...');
requestAnimationFrame((ts) => gameLoop(ts, ctx, players)); 