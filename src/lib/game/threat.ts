/**
 * How dangerous solo hostiles are on each wave. Pure, so it can be tested and
 * tuned in one place. Multiplayer NPCs are simulated by GameRoom and do not
 * read this yet.
 *
 * Wave 1 matches the original enemy exactly. Each later wave adds one new
 * kind of pressure on top of steeper numbers:
 *   2  tougher hulls, faster fire
 *   3  three-shot spread volleys
 *   4  homing shots that bend through space toward you
 *   5  gravity wells: hostiles drag your ship toward them; blink-jumps
 *   6  five-shot volleys, stronger wells and homing, frequent blinks
 */
export interface Threat {
	/** Hull points for a newly spawned hostile. */
	health: number;
	/** Multiplier on base NPC chase speed. */
	speedMul: number;
	/** Seconds between volleys (before jitter). */
	shootInterval: number;
	/** Lasers per volley, fanned across `spreadRad`. */
	volley: number;
	spreadRad: number;
	/** Damage per laser hit. */
	damage: number;
	/** Multiplier on base enemy laser speed. */
	laserSpeedMul: number;
	/** Turn rate (rad/s) of enemy shots toward the player; 0 = straight. */
	homing: number;
	/** Pull on the player (units/s) at point-blank, falling off to 0 at `wellRange`. */
	wellPull: number;
	wellRange: number;
	/** Mean seconds between blink-jumps next to the player; 0 = never. */
	blinkInterval: number;
	/** Engagement range for firing. */
	fireRange: number;
	/** Minimum hostiles kept alive. */
	minHostile: number;
	/** One line announcing what is new this wave. */
	announce: string;
}

const TABLE: Threat[] = [
	{ health: 30, speedMul: 1, shootInterval: 5, volley: 1, spreadRad: 0, damage: 15, laserSpeedMul: 1, homing: 0, wellPull: 0, wellRange: 0, blinkInterval: 0, fireRange: 40, minHostile: 1, announce: '' },
	{ health: 45, speedMul: 1.15, shootInterval: 4, volley: 1, spreadRad: 0, damage: 15, laserSpeedMul: 1.15, homing: 0, wellPull: 0, wellRange: 0, blinkInterval: 0, fireRange: 45, minHostile: 2, announce: 'Hostile hulls reinforced. They fire faster.' },
	{ health: 60, speedMul: 1.25, shootInterval: 3.6, volley: 3, spreadRad: 0.35, damage: 15, laserSpeedMul: 1.25, homing: 0, wellPull: 0, wellRange: 0, blinkInterval: 0, fireRange: 50, minHostile: 3, announce: 'Hostiles fire spread volleys.' },
	{ health: 80, speedMul: 1.35, shootInterval: 3.2, volley: 3, spreadRad: 0.4, damage: 17, laserSpeedMul: 1.3, homing: 0.8, wellPull: 0, wellRange: 0, blinkInterval: 0, fireRange: 55, minHostile: 4, announce: 'Spacetime is bending: hostile shots curve toward you.' },
	{ health: 100, speedMul: 1.45, shootInterval: 2.8, volley: 3, spreadRad: 0.45, damage: 18, laserSpeedMul: 1.35, homing: 1.0, wellPull: 5, wellRange: 30, blinkInterval: 14, fireRange: 60, minHostile: 5, announce: 'Gravity wells: hostiles drag your ship in. Some can blink.' },
	{ health: 130, speedMul: 1.6, shootInterval: 2.4, volley: 5, spreadRad: 0.6, damage: 20, laserSpeedMul: 1.45, homing: 1.3, wellPull: 7, wellRange: 36, blinkInterval: 9, fireRange: 65, minHostile: 6, announce: 'The lattice fights back. Full-strength hostiles.' }
];

export function threatForWave(wave: number): Threat {
	const i = Math.max(1, Math.min(TABLE.length, Math.floor(wave) || 1)) - 1;
	return TABLE[i];
}

/** Hull damage per player laser hit. Wave 1's 30-point hull falls to one hit;
 *  wave 6's 130 takes five. */
export const PLAYER_LASER_DAMAGE = 30;
