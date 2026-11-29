<script lang="ts">
	import { T, useTask } from '@threlte/core';
	import * as THREE from 'three';
	import FollowCamera from './FollowCamera.svelte';
	import PlayerShip from './PlayerShip.svelte';
	import OtherPlayerShip from './OtherPlayerShip.svelte';
	import Asteroid from './Asteroid.svelte';
	import NpcShip from './NpcShip.svelte';
	import LaserBeam from './LaserBeam.svelte';
	import Starfield from './Starfield.svelte';
	import PuzzleStructure from './PuzzleStructure.svelte';
	import PowerUp from './PowerUp.svelte';
	import HexGrid from './HexGrid.svelte';
	import SphereSurface from './SphereSurface.svelte';import ScorePopup from './ScorePopup.svelte';import ShipExplosion from './ShipExplosion.svelte';	import { world, resetWorld, projectToSphere, projectToTangent, sphereDistance, sphereDistanceSq, sphereDirection, getTangentFrame, getPlayerFrame, surfaceProximity, transportTangent, randomSpherePositionNear, reorthogonalizePlayerUp, SPHERE_RADIUS } from '$lib/game/world';
	import { deathReplay } from '$lib/stores/deathReplay.svelte';
	import {
		generateAsteroids,
		generateNpcs,
		generatePuzzleNodes,
		generatePowerUps,
		resetIdCounter
	} from '$lib/game/procedural';
	import { checkCollisions } from '$lib/game/collision';
	import { checkPuzzleProgress, isPuzzleSolved, isWaveSolved, findNearestPuzzleNode, generateHint } from '$lib/game/puzzle';
	import { E8_TOTAL_WAVES } from '$lib/game/e8';
	import { NODE_ALIGN_RATE, NODE_CONNECT_DIST, SATELLITE_ALIGN_RATE } from '$lib/shared/protocol';
	import { threatForWave, PLAYER_LASER_DAMAGE } from '$lib/game/threat';
	import { sfx } from '$lib/audio/sfx';
	import { gameState, saveSoloWave } from '$lib/stores/gameState.svelte';
	import { inputState } from '$lib/stores/inputState.svelte';
	import { sendPosition, setInput, sendFire, isConnected } from '$lib/stores/socketClient';
	import { authState } from '$lib/stores/authState.svelte';
	import { TOTAL_FRAGMENTS, type FragmentData } from '$lib/game/fragments';

	// Get or create a persistent guest ID for anonymous leaderboard entries
	function getGuestId(): string {
		if (typeof localStorage === 'undefined') return crypto.randomUUID();
		let id = localStorage.getItem('starspace_guest_id');
		if (!id) {
			id = crypto.randomUUID();
			localStorage.setItem('starspace_guest_id', id);
		}
		return id;
	}

	/**
	 * NODE_CONNECT_DIST and NODE_ALIGN_RATE now live in shared/protocol.ts so
	 * the server aligns at the same speed — it was running 0.05 against this
	 * file's 0.015, so the same node behaved differently in multiplayer.
	 *
	 * On the rate itself: 0.05 locked a node in ~11 frames. That was fine when
	 * alignment was gated behind holding a key, but it happens automatically
	 * now, so at that rate flying past a node would snap it in before the
	 * player registered anything — and the ring, bar and map arc would never be
	 * legible. 0.015 takes roughly 0.6-1.8s depending on how far the node has to
	 * travel, so staying put on a node is a deliberate act with visible progress.
	 */
	/** Reference scatter distance used to scale the align readout (see puzzle.ts). */
	const NODE_ALIGN_REFERENCE = 40;

	// Load personal best from localStorage
	function loadPersonalBest(): number {
		if (typeof localStorage === 'undefined') return 0;
		const stored = localStorage.getItem('starspace_personal_best');
		return stored ? parseInt(stored, 10) || 0 : 0;
	}

	// Save personal best to localStorage
	function savePersonalBest(score: number): void {
		if (typeof localStorage === 'undefined') return;
		const current = loadPersonalBest();
		if (score > current) {
			localStorage.setItem('starspace_personal_best', String(score));
			gameState.personalBest = score;
		}
	}

	// Initialize personal best from storage
	gameState.personalBest = loadPersonalBest();

	// Submit solo score to leaderboard and capture the result
	async function submitSoloScore(score: number, wave: number): Promise<void> {
		// Always save personal best locally
		if (score > 0) savePersonalBest(score);

		// Reset leaderboard state for this death
		gameState.leaderboardSubmitted = false;
		gameState.leaderboardRank = null;
		gameState.leaderboardNewHighScore = false;
		gameState.leaderboardError = null;
		gameState.leaderboardTop = [];

		try {
			// Only submit if score > 0
			if (score > 0) {
				const payload: Record<string, unknown> = { score, wave };

				// Include guest identity if not logged in
				if (!authState.isLoggedIn) {
					payload.guestId = getGuestId();
					payload.guestName = 'Guest';
				}

				const postRes = await fetch('/api/leaderboard', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(payload)
				});

				if (postRes.ok) {
					const data = await postRes.json() as { success: boolean; rank?: number; newHighScore?: boolean };
					if (data.success) {
						gameState.leaderboardSubmitted = true;
						gameState.leaderboardRank = data.rank ?? null;
						gameState.leaderboardNewHighScore = data.newHighScore ?? false;
					} else {
						gameState.leaderboardError = 'Failed to submit';
					}
				} else {
					gameState.leaderboardError = 'Server error';
				}
			} else {
				// Score is 0 — nothing to submit, mark as handled
				gameState.leaderboardSubmitted = true;
			}

			// Always fetch top scores so the death screen shows the leaderboard
			try {
				const topRes = await fetch('/api/leaderboard?limit=5');
				if (topRes.ok) {
					const topData = await topRes.json() as { entries: { userId: string; username: string; score: number; wave: number }[] };
					gameState.leaderboardTop = topData.entries ?? [];
				}
			} catch { /* best effort */ }
		} catch {
			gameState.leaderboardError = 'Could not reach server';
		}
	}

	// Render distance for entities - beyond this they're culled (chord distance on sphere)
	// On a sphere with R=200, chord dist ~100 covers about 29° of arc
	const RENDER_DISTANCE = 100;

	/** Unlock the next E8 fragment via the secrets API */
	async function unlockFragment(): Promise<void> {
		if (!authState.isLoggedIn) {
			// Guest: no fragment stored, overlay will show login prompt
			gameState.lastUnlockedFragment = null;
			return;
		}

		try {
			const res = await fetch('/api/secrets/unlock', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					mode: gameState.mode,
					sessionId: gameState.gameSessionId,
					solveTimestamp: Date.now(),
				}),
			});

			if (res.ok) {
				const data = await res.json() as {
					success: boolean;
					fragment: FragmentData | null;
					fragmentCount: number;
					metaSolved: boolean;
					alreadyComplete?: boolean;
				};
				if (data.success) {
					gameState.lastUnlockedFragment = data.fragment;
					gameState.fragmentCount = data.fragmentCount;
					// `lastUnlockedFragment` has no renderer — nothing in-game ever
					// told the player a fragment had been recovered. Now that this
					// fires once a wave rather than once a lattice, say so on the
					// channel that already exists, and point at where they live.
					if (data.fragment) {
						gameState.addHint(
							'system',
							`✦ Fragment ${data.fragmentCount}/${TOTAL_FRAGMENTS} recovered — view at /secrets`
						);
					}
				}
			}
		} catch {
			// Non-critical — game continues even if fragment API fails
			gameState.lastUnlockedFragment = null;
		}
	}

	// Initialize the game world on sphere surface
	resetIdCounter();
	resetWorld();
	world.asteroids = generateAsteroids(100);
	world.npcs = generateNpcs(gameState.npcCount);
	world.puzzleNodes = generatePuzzleNodes(gameState.wave);
	world.powerUps = generatePowerUps(50);

	// Reactive entity lists (controls which components are rendered)
	// Entities render at their wrapped position relative to player automatically
	let asteroidIds = $state(world.asteroids.map((a) => a.id));
	let npcIds = $state(world.npcs.map((n) => n.id));
	let laserIds = $state<string[]>([]);
	let powerUpIds = $state(world.powerUps.map((p) => p.id));
	let otherPlayerIds = $state<string[]>([]);

	// Score popups for kill feedback
	interface ScorePopupData {
		id: number;
		x: number;
		y: number;
		z: number;
		points: number;
	}
	let scorePopups = $state<ScorePopupData[]>([]);
	let nextPopupId = 0;

	function spawnScorePopup(x: number, y: number, z: number, points: number): void {
		scorePopups.push({ id: nextPopupId++, x, y, z, points });
	}

	function removeScorePopup(id: number): void {
		scorePopups = scorePopups.filter((p) => p.id !== id);
	}

	let sendTimer = 0;
	let spawnTimer = 0;
	let nextLaserId = 0;
	let collisionCooldown = 0;
	let listUpdateTimer = 0;

	const SHOOT_COOLDOWN = 0.15;
	const LASER_SPEED = 35;
	const LASER_LIFE = 2;
	const NPC_SPEED = 6;
	const NPC_SHOOT_RATE = 5;
	let musicWave = 0;
	$effect(() => {
		const onKey = (e: KeyboardEvent) => {
			if ((e.key === 'm' || e.key === 'M') && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLTextAreaElement)) {
				gameState.muted = sfx.toggleMute();
			}
		};
		window.addEventListener('keydown', onKey);
		return () => {
			window.removeEventListener('keydown', onKey);
			sfx.music.stop();
		};
	});

	/** A fresh hostile scaled to the current wave's threat. */
	function makeHostileNpc(id: string, pos: THREE.Vector3): (typeof world.npcs)[number] {
		const t = threatForWave(gameState.wave);
		return {
			id,
			position: pos,
			velocity: new THREE.Vector3(0, 0, 0),
			rotation: new THREE.Euler(0, 0, 0),
			radius: 1.2,
			health: t.health,
			maxHealth: t.health,
			shootCooldown: 2 + Math.random() * 2,
			destroyed: false,
			converted: false,
			conversionProgress: 0,
			targetNodeId: null,
			orbitAngle: Math.random() * Math.PI * 2,
			orbitDistance: 5 + Math.random() * 3,
			hintTimer: 3 + Math.random() * 2,
			hintData: null,
			blinkTimer: t.blinkInterval > 0 ? t.blinkInterval * (0.5 + Math.random()) : undefined
		};
	}
	const _wellDir = new THREE.Vector3();
	const _homeDir = new THREE.Vector3();

	// Pooled temp vectors for game loop (avoid per-frame allocations)
	const _oldPos = new THREE.Vector3();
	const _npcNormal = new THREE.Vector3();
	const _npcUnitDir = new THREE.Vector3();
	const _npcPerp = new THREE.Vector3();
	const _npcTangent = new THREE.Vector3();
	const _surfaceTarget = new THREE.Vector3();
	const RENDER_DISTANCE_SQ = RENDER_DISTANCE * RENDER_DISTANCE;

	// Main game loop
	useTask((delta) => {
		if (gameState.phase !== 'playing') return;

		// During death replay, only tick the replay and keep entities animating
		if (deathReplay.active) {
			const dt = Math.min(delta, 0.1);
			deathReplay.tick();
			// Keep entities moving for visual continuity during replay
			updateLasers(dt);
			updateAsteroids(dt, gameState.mode === 'multiplayer' && isConnected());
			updateNpcs(dt, gameState.mode === 'multiplayer' && isConnected());
			updateEntityLists(dt);
			return;
		}

		// Clamp delta to avoid physics explosions on tab-switch
		const dt = Math.min(delta, 0.1);

		if (musicWave !== gameState.wave) {
			musicWave = gameState.wave;
			sfx.music.start(musicWave);
		}

		// In multiplayer, server is authoritative for entity simulation
		const isMP = gameState.mode === 'multiplayer' && isConnected();

		// Client-side prediction: always simulate player locally for responsiveness
		updatePlayer(dt);
		updateShooting(dt);
		updateLasers(dt);

		// Always run entity simulation locally (even in MP) for smooth visuals
		// Server corrections are applied via interpolation in socketClient
		updateAsteroids(dt, isMP);
		updateNpcs(dt, isMP);

		updatePowerUps(dt);

		// Tick buff expiry timers
		gameState.tickBuffs();

		if (!isMP) {
			// Solo mode: client handles all collision detection
			// Check laser collisions every frame (lasers move fast and can skip through targets)
			handleLaserCollisions();

			collisionCooldown -= dt;
			if (collisionCooldown <= 0) {
				collisionCooldown = 0.05; // Check entity collisions ~20fps
				handleCollisions();
			}

			updatePuzzle();
		}

		updateEntityLists(dt);
		syncMultiplayer(dt);

		if (!isMP) {
			respawnEntities(dt);
			spawnNewPowerUps(dt);
		}

		// Record frame for death replay buffer
		deathReplay.record(
			world.player.position.x, world.player.position.y, world.player.position.z,
			world.playerUp.x, world.playerUp.y, world.playerUp.z,
			world.player.rotation.z
		);

		checkGameOver();
	});

	function updatePlayer(dt: number): void {
		const isMultiplayer = gameState.mode === 'multiplayer' && isConnected();

		// Always simulate player movement locally for responsiveness (client-side prediction)
		const speed = world.player.speed;
		let mx = inputState.moveX;
		let my = inputState.moveY;
		// Normalize diagonal movement so it's not faster than cardinal
		const moveMag = Math.sqrt(mx * mx + my * my);
		if (moveMag > 1) {
			mx /= moveMag;
			my /= moveMag;
		}

		// Move along sphere surface using the parallel-transported player frame
		// so controls are relative to the camera, not the geographic poles
		const { east, north } = getPlayerFrame(world.player.position);
		world.player.velocity.copy(east).multiplyScalar(mx * speed).addScaledVector(north, my * speed);

		// Save old position for accurate parallel transport via Rodrigues rotation
		_oldPos.copy(world.player.position);
		world.player.position.addScaledVector(world.player.velocity, dt);
		projectToSphere(world.player.position);

		// Parallel-transport the player's "up" using exact Rodrigues rotation
		transportTangent(world.playerUp, world.player.position, _oldPos);

		// Re-orthogonalize every frame to prevent any drift accumulation
		reorthogonalizePlayerUp();

		// Aim rotation (always local for responsiveness)
		// Dead zone: ignore mouse aim near screen center to prevent jittery rotation
		const aimMag = Math.sqrt(inputState.aimX * inputState.aimX + inputState.aimY * inputState.aimY);
		let targetRotZ = world.player.rotation.z;
		if (aimMag > 0.1) {
			targetRotZ = Math.atan2(inputState.aimY, inputState.aimX) - Math.PI / 2;
		} else if (inputState.moveX !== 0 || inputState.moveY !== 0) {
			// Fall back to movement direction when mouse is near center
			targetRotZ = Math.atan2(inputState.moveY, inputState.moveX) - Math.PI / 2;
		}
		// Smooth rotation to target (lerp with shortest-arc handling)
		let angleDiff = targetRotZ - world.player.rotation.z;
		// Wrap to [-PI, PI] for shortest rotation path
		while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
		while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;
		const rotSmooth = 1 - Math.exp(-18 * dt); // fast but not instant
		world.player.rotation.z += angleDiff * rotSmooth;
		
		// Send inputs to server in multiplayer mode
		if (isMultiplayer) {
			setInput({
				thrust: inputState.moveX !== 0 || inputState.moveY !== 0,
				rotateX: mx,  // Legacy: abstract move direction
				rotateY: my,  // Legacy: abstract move direction
				rotateZ: world.player.rotation.z,
				// World-space velocity: matches what we just applied locally.
				// Server applies this directly, eliminating frame mismatch.
				velX: world.player.velocity.x,
				velY: world.player.velocity.y,
				velZ: world.player.velocity.z
			});
		}
	}

	function updateShooting(dt: number): void {
		world.player.shootCooldown -= dt;
		if (inputState.shooting && world.player.shootCooldown <= 0) {
			world.player.shootCooldown = SHOOT_COOLDOWN;
			// Ship sprite default "up" is +Y, rotation.z already subtracts PI/2, so add PI/2 to fire forward
			const angle = world.player.rotation.z + Math.PI / 2;
			
			// Fire direction in tangent plane (3D world coords)
			const { east, north } = getPlayerFrame(world.player.position);
			const dir = east.clone().multiplyScalar(Math.cos(angle)).addScaledVector(north, Math.sin(angle));
			
			// Determine how many shots to fire (multishot = 2 lasers spread 1 degree apart)
			const hasMultishot = gameState.hasMultishot;
			const SPREAD_DEG = 1; // degrees between each laser
			const SPREAD_RAD = SPREAD_DEG * (Math.PI / 180);
			// With 2 lasers: offsets are -0.5 and +0.5 (centered spread)
			const shotCount = hasMultishot ? 2 : 1;
			const offsets = hasMultishot ? [-0.5, 0.5] : [0];
			
			sfx.shoot();
			for (const offset of offsets) {
				const spreadAngle = angle + offset * SPREAD_RAD;
				const shotDir = east.clone().multiplyScalar(Math.cos(spreadAngle)).addScaledVector(north, Math.sin(spreadAngle));
				
				// Spawn laser from the front of the ship (offset in firing direction on sphere)
				const spawnOffset = 1.5;
				const spawnPos = world.player.position.clone().addScaledVector(shotDir, spawnOffset);
				projectToSphere(spawnPos);
				
				// In multiplayer, send fire event to server which creates authoritative laser
				if (gameState.mode === 'multiplayer' && isConnected()) {
					sendFire(shotDir);
				}
				
				// Create local laser for immediate feedback (client prediction)
				world.lasers.push({
					id: `laser_${nextLaserId++}`,
					position: spawnPos,
					direction: shotDir,
					speed: LASER_SPEED,
					life: LASER_LIFE,
					owner: 'player',
					radius: 0.3
				});
			}
		}
	}

	function updateLasers(dt: number): void {
		for (let i = world.lasers.length - 1; i >= 0; i--) {
			const laser = world.lasers[i];
			// Homing shots bend toward the player along the surface.
			if (laser.homing && laser.owner !== 'player') {
				const { dx, dy, dz, dist } = sphereDirection(laser.position, world.player.position);
				if (dist > 0.5 && dist < 60) {
					_homeDir.set(dx / dist, dy / dist, dz / dist);
					laser.direction.lerp(_homeDir, Math.min(1, laser.homing * dt)).normalize();
				}
			}
			laser.position.addScaledVector(laser.direction, laser.speed * dt);
			laser.life -= dt;
			
			// Keep on sphere surface
			projectToSphere(laser.position);
			
			// Parallel-transport direction to stay tangent to sphere at new position.
			// This makes lasers travel along great circles instead of slowing down.
			projectToTangent(laser.direction, laser.position);
			laser.direction.normalize();
			
			if (laser.life <= 0) {
				world.lasers.splice(i, 1);
			}
		}
	}

	function updateAsteroids(dt: number, isMP: boolean): void {
		for (const ast of world.asteroids) {
			if (ast.destroyed) continue;

			if (isMP && ast._serverTarget) {
				// In MP: smoothly interpolate toward server position per-frame.
				// Don't run local drift sim — it fights server corrections and causes jitter.
				const factor = 1 - Math.exp(-8 * dt);
				ast.position.lerp(ast._serverTarget, factor);
				projectToSphere(ast.position);
			} else {
				// Solo / no server target yet: drift on sphere surface using world-space velocity.
				ast.position.addScaledVector(ast.velocity, dt);
				projectToSphere(ast.position);
				// Re-project velocity to tangent plane to keep it tangent after projection
				projectToTangent(ast.velocity, ast.position);
			}

			ast.rotation.x += ast.rotationSpeed.x * dt;
			ast.rotation.y += ast.rotationSpeed.y * dt;
		}
	}

	function updateNpcs(dt: number, isMP: boolean): void {
		for (const npc of world.npcs) {
			if (npc.destroyed) continue;

			// In multiplayer, server is authoritative for NPC AI.
			// Just smoothly interpolate position toward server target each frame
			// instead of running local AI which fights server corrections.
			if (isMP) {
				if (npc._serverTarget) {
					const factor = 1 - Math.exp(-10 * dt);
					npc.position.lerp(npc._serverTarget, factor);
					projectToSphere(npc.position);
				}
				// Rotation & conversion state already set by syncNpcs
				continue;
			}

			// Handle converted NPCs - they navigate to puzzle nodes and orbit
			if (npc.converted) {
				updateConvertedNpc(npc, dt);
				continue;
			}

			// Handle conversion animation
			if (npc.conversionProgress > 0 && npc.conversionProgress < 1) {
				npc.conversionProgress += dt * 2; // 0.5 second conversion
				if (npc.conversionProgress >= 1) {
					npc.converted = true;
					npc.conversionProgress = 1;
					// Zero out chase velocity so it doesn't linger
					npc.velocity.set(0, 0, 0);
					gameState.convertedNpcCount++;
					// Find nearest puzzle node (prefer untargeted ones)
					const takenNodeIds = getTargetedNodeIds(npc);
					const nearestNode = findNearestPuzzleNode(npc.position, world.puzzleNodes, takenNodeIds, gameState.wave);
					npc.targetNodeId = nearestNode?.id || null;
				}
				// During conversion, spin in place
				npc.rotation.z += dt * 10;
				continue;
			}

			// Chase player on sphere surface
			// sphereDirection returns a tangent-plane vector in WORLD-space (dx,dy,dz).
			// Use it directly as a 3D velocity direction instead of incorrectly decomposing
			// dx/dy as east/north components (which only works at spawn).
			const threat = threatForWave(gameState.wave);
			const NPC_SPEED = 6 * threat.speedMul;

			// Blink-jump: fold space and reappear just off the player's flank.
			if (npc.blinkTimer !== undefined && threat.blinkInterval > 0) {
				npc.blinkTimer -= dt;
				if (npc.blinkTimer <= 0) {
					npc.blinkTimer = threat.blinkInterval * (0.6 + Math.random() * 0.8);
					if (sphereDistance(npc.position, world.player.position) < 90) {
						npc.position.copy(randomSpherePositionNear(world.player.position, 12, 18));
						sfx.blink();
						npc.shootCooldown = Math.min(npc.shootCooldown, 0.6);
					}
				}
			}

			const { dx, dy, dz, dist } = sphereDirection(npc.position, world.player.position);

			// Gravity well: drag the player toward this hostile.
			if (threat.wellPull > 0 && dist > 3 && dist < threat.wellRange && gameState.isAlive) {
				const pull = threat.wellPull * (1 - dist / threat.wellRange);
				_wellDir.set(-dx / dist, -dy / dist, -dz / dist);
				world.player.position.addScaledVector(_wellDir, pull * dt);
				projectToSphere(world.player.position);
			}

			if (dist > 0.01) {
				if (dist > 2.5) {
					// Chase: tangent vector IS the correct 3D velocity direction
					npc.velocity.set(dx / dist * NPC_SPEED, dy / dist * NPC_SPEED, dz / dist * NPC_SPEED);
				} else {
					// Circle: perpendicular to chase direction in tangent plane
					_npcNormal.copy(npc.position).normalize();
					_npcUnitDir.set(dx / dist, dy / dist, dz / dist);
					_npcPerp.crossVectors(_npcNormal, _npcUnitDir);
					npc.velocity.copy(_npcPerp).multiplyScalar(NPC_SPEED * 0.8);
				}

				// Facing: decompose tangent into local frame via dot products
				const { east, north } = getTangentFrame(npc.position);
				_npcTangent.set(dx, dy, dz);
				const eastComp = _npcTangent.dot(east);
				const northComp = _npcTangent.dot(north);
				npc.rotation.z = Math.atan2(eastComp, -northComp);
			}

			npc.position.addScaledVector(npc.velocity, dt);
			projectToSphere(npc.position);

			// NPC shooting
			npc.shootCooldown -= dt;
			if (npc.shootCooldown <= 0 && dist < threat.fireRange) {
				npc.shootCooldown = threat.shootInterval * (NPC_SHOOT_RATE / 5) + Math.random();
				// Fire toward player: tangent vector is already the correct 3D direction
				const fireDir = dist > 0.01
					? new THREE.Vector3(dx / dist, dy / dist, dz / dist)
					: getTangentFrame(npc.position).east.clone();
				const normal = npc.position.clone().normalize();
				const side = new THREE.Vector3().crossVectors(normal, fireDir);
				if (dist < 30) sfx.enemyShoot();
				for (let k = 0; k < threat.volley; k++) {
					const off = threat.volley > 1 ? (k / (threat.volley - 1) - 0.5) * threat.spreadRad : 0;
					const dir = fireDir.clone().multiplyScalar(Math.cos(off)).addScaledVector(side, Math.sin(off)).normalize();
					world.lasers.push({
						id: `laser_${nextLaserId++}`,
						position: npc.position.clone(),
						direction: dir,
						speed: LASER_SPEED * 0.5 * threat.laserSpeedMul,
						life: LASER_LIFE * 0.7,
						owner: npc.id,
						radius: 0.2,
						damage: threat.damage,
						homing: threat.homing || undefined
					});
				}
			}
		}
	}

	/** Get set of node IDs already targeted by other converted NPCs (excluding the given NPC) */
	function getTargetedNodeIds(excludeNpc: typeof world.npcs[0]): Set<string> {
		const ids = new Set<string>();
		for (const other of world.npcs) {
			if (other === excludeNpc || other.destroyed || !other.converted) continue;
			if (other.targetNodeId) ids.add(other.targetNodeId);
		}
		return ids;
	}

	function updateConvertedNpc(npc: typeof world.npcs[0], dt: number): void {
		// Find target puzzle node
		let targetNode = world.puzzleNodes.find(n => n.id === npc.targetNodeId);
		
		// Reassign if no target or current target is already connected
		if (!targetNode || targetNode.connected) {
			const takenNodeIds = getTargetedNodeIds(npc);
			const nearest = findNearestPuzzleNode(npc.position, world.puzzleNodes, takenNodeIds, gameState.wave);
			if (nearest) {
				targetNode = nearest;
				npc.targetNodeId = nearest.id;
			} else {
				return; // No unconnected nodes left
			}
		}
		if (!targetNode) return;

		// NPC stays on the sphere surface.
		// Orbit the surface point directly above the puzzle node.
		_surfaceTarget.copy(targetNode.position);
		projectToSphere(_surfaceTarget);
		const dist = sphereDistance(npc.position, _surfaceTarget);

		if (dist > npc.orbitDistance + 2) {
			// Navigate on sphere surface toward the point above the node
			const { dx, dy, dz, dist: dMag } = sphereDirection(npc.position, _surfaceTarget);
			const navSpeed = NPC_SPEED * 3;
			if (dMag > 0.01) {
				npc.velocity.set(dx / dMag * navSpeed, dy / dMag * navSpeed, dz / dMag * navSpeed);
				const { east, north } = getTangentFrame(npc.position);
				_npcTangent.set(dx, dy, dz);
				npc.rotation.z = Math.atan2(_npcTangent.dot(east), -_npcTangent.dot(north));
			}
			npc.position.addScaledVector(npc.velocity, dt);
			projectToSphere(npc.position);
		} else {
			// Orbit on sphere surface above the node
			npc.orbitAngle += dt * 1.5;
			const { east: te, north: tn } = getTangentFrame(_surfaceTarget);
			npc.position.copy(_surfaceTarget)
				.addScaledVector(te, Math.cos(npc.orbitAngle) * npc.orbitDistance)
				.addScaledVector(tn, Math.sin(npc.orbitAngle) * npc.orbitDistance);
			projectToSphere(npc.position);
			npc.rotation.z = npc.orbitAngle + Math.PI / 2;
			
			// Work the node, continuously — see SATELLITE_ALIGN_RATE. This used to
			// ride the hint timer, so a satellite nudged its node 1% once every
			// 4-7 seconds and contributed about 1/165th of a player.
			if (!targetNode.connected) {
				targetNode.position.lerp(
					targetNode.targetPosition,
					1 - Math.pow(1 - SATELLITE_ALIGN_RATE, dt)
				);
			}

			// Generate hints while orbiting
			npc.hintTimer -= dt;
			if (npc.hintTimer <= 0) {
				npc.hintTimer = 4 + Math.random() * 3;
				const hint = generateHint(targetNode, world.puzzleNodes);
				npc.hintData = hint;
				gameState.addHint(targetNode.id, hint);
				if (gameState.isAlive) gameState.score += 5;
			}
		}
	}

	function updatePowerUps(dt: number): void {
		for (const pu of world.powerUps) {
			if (pu.collected) continue;
			pu.bobPhase += dt * 2;
		}
	}

	function handleLaserCollisions(): void {
		// Runs every frame to prevent fast lasers passing through NPCs
		for (const laser of world.lasers) {
			if (laser.life <= 0 || laser.owner !== 'player') continue;
			for (const npc of world.npcs) {
				if (npc.destroyed || npc.converted || npc.conversionProgress > 0) continue;
				const hitDist = laser.radius + npc.radius + 1.0;
				if (sphereDistanceSq(laser.position, npc.position) < hitDist * hitDist) {
					laser.life = 0;
					npc.health -= PLAYER_LASER_DAMAGE;
					if (npc.health > 0) {
						if (gameState.isAlive) gameState.score += 5;
						sfx.hit();
						break;
					}
					npc.health = 0;
					npc.conversionProgress = 0.01;
					sfx.convert();
					const points = 25;
					if (gameState.isAlive) gameState.score += points;
					spawnScorePopup(npc.position.x, npc.position.y, npc.position.z, points);
					break;
				}
			}
		}
	}

	function handleCollisions(): void {
		const events = checkCollisions();
		// Recomputed from this frame's events below; cleared first so the prompt
		// disappears as soon as the player flies off a node.
		let inRange: { id: string; align: number; } | null = null;
		for (const event of events) {
			switch (event.type) {
				case 'laser-npc':
					// Handled every frame in handleLaserCollisions
					break;
				case 'laser-player': {
					if (Date.now() < world.player.damageCooldownUntil) break;
					const laser = world.lasers.find((l) => l.id === event.entityA);
					if (laser) {
						laser.life = 0;
						const rawDmg = laser.damage ?? 15;
						const overflow = gameState.applyShieldDamage(rawDmg);
						if (overflow > 0) {
							gameState.health = Math.max(0, gameState.health - overflow);
							sfx.damage();
							world.player.health = gameState.health;
							gameState.flashDamage();
						}
					}
					break;
				}
				case 'player-npc': {
					if (Date.now() < world.player.damageCooldownUntil) break;
					const npcDmg = 25;
					const npcOverflow = gameState.applyShieldDamage(npcDmg);
					if (npcOverflow > 0) {
						gameState.health = Math.max(0, gameState.health - npcOverflow);
						sfx.damage();
						world.player.health = gameState.health;
						gameState.flashDamage();
					}
					// Skip teleport if this hit killed the player
					if (gameState.health <= 0) break;
					// Teleport player a short distance away from the NPC
					let safePos = randomSpherePositionNear(world.player.position, 10, 20);
					let attempts = 0;
					while (attempts < 10) {
						const tooClose = world.npcs.some(
							(n) => !n.destroyed && sphereDistance(safePos, n.position) < 8
						);
						if (!tooClose) break;
						safePos = randomSpherePositionNear(world.player.position, 10, 20);
						attempts++;
					}
					world.player.position.copy(safePos);
					projectToSphere(world.player.position);
					// Re-derive playerUp for the new position
					reorthogonalizePlayerUp();
					world.player.velocity.set(0, 0, 0);
					// 1-second invincibility
					world.player.damageCooldownUntil = Date.now() + 1000;
					break;
				}
				case 'player-powerup': {
					const pu = world.powerUps.find((p) => p.id === event.entityB);
					if (pu && !pu.collected) {
						pu.collected = true;
						sfx.pickup();
						switch (pu.type) {
							case 'health': {
								const healAmount = 25;
								const before = gameState.health;
								gameState.health = Math.min(gameState.maxHealth, gameState.health + healAmount);
								const actual = Math.round(gameState.health - before);
								gameState.flashHealth();
								gameState.notifyPickup('health', `+${actual} HP restored`);
								break;
							}
							case 'speed': {
								const speedDuration = 8000;
								world.player.speed = 20;
								gameState.addBuff('speed', speedDuration);
								gameState.notifyPickup('speed', `Speed x1.7 for ${speedDuration / 1000}s`);
								setTimeout(() => {
									world.player.speed = 12;
								}, speedDuration);
								break;
							}
							case 'multishot': {
								const multiDuration = 10000;
								if (gameState.isAlive) gameState.score += 25;
								gameState.addBuff('multishot', multiDuration);
								gameState.notifyPickup('multishot', `+25 points & multi-shot for ${multiDuration / 1000}s`);
								break;
							}
							case 'shield': {
								const shieldHeal = 50;
								const shieldDuration = 12000;
								const before2 = gameState.health;
								gameState.health = Math.min(gameState.maxHealth, gameState.health + shieldHeal);
								const actual2 = Math.round(gameState.health - before2);
								gameState.flashHealth();
								gameState.addBuff('shield', shieldDuration);
								gameState.notifyPickup('shield', `+${actual2} HP & shield (${gameState.maxShieldHealth} HP) for ${shieldDuration / 1000}s`);
								break;
							}
						}
					}
					break;
				}
				case 'player-puzzlenode': {
					const node = world.puzzleNodes.find((n) => n.id === event.entityB);
					// Surface the nearest actionable node so the HUD and minimap can
					// show what is happening.
					if (node && !node.connected) {
						// 0 at the reference scatter distance, 1 at the lock-in
						// threshold. Same 40/8 scale checkPuzzleProgress uses.
						const gap = node.position.distanceTo(node.targetPosition);
						const align = Math.max(0, Math.min(1, 1 - (gap - NODE_CONNECT_DIST) / (NODE_ALIGN_REFERENCE - NODE_CONNECT_DIST)));
						if (!inRange || align > inRange.align) inRange = { id: node.id, align };
					}
					// Alignment happens by being there, not by holding a key. The old
					// gate was the E key, which mobile has no way to press — half the
					// audience simply could not touch the puzzle.
					if (node && !node.connected && gameState.isAlive) {
						// Lerp node toward target inside the sphere (no surface
						// projection). In multiplayer this is local prediction only —
						// the server runs the same alignment against its own copy and
						// corrects us on the next state broadcast. We deliberately do
						// not send the result: the server used to accept a client's
						// node position verbatim, which let any client drop every node
						// onto its vertex from anywhere on the sphere.
						node.position.lerp(node.targetPosition, NODE_ALIGN_RATE);
						if (node.position.distanceTo(node.targetPosition) < NODE_CONNECT_DIST) {
							node.connected = true;
							sfx.nodeLock();
							// Confirm the lock-in on the puzzle's own channel. Without
							// this a node simply stopped glowing and nothing said the
							// player had achieved anything.
							{
								const waveNodes = world.puzzleNodes.filter((n) => n.wave === gameState.wave);
								const done = waveNodes.filter((n) => n.connected).length;
								gameState.addHint(node.id, `Node aligned — ${done}/${waveNodes.length} in this wave`);
							}
						}
					}
					break;
				}
			}
		}

		// Publish this frame's result so the HUD can prompt. Assigned once rather
		// than per-event to avoid churning reactive state inside the loop.
		const prev = gameState.nodeInRange;
		if (!prev !== !inRange || (prev && inRange && (prev.id !== inRange.id || Math.abs(prev.align - inRange.align) > 0.01))) {
			gameState.nodeInRange = inRange;
		}
		const waveNodes = world.puzzleNodes.filter((n) => n.wave === gameState.wave);
		gameState.nodesInWave = waveNodes.length;
		gameState.nodesAligned = waveNodes.filter((n) => n.connected).length;
		updateNodeGuide(inRange !== null);
	}

	/** Point the HUD at the nearest unaligned node of this wave. */
	function updateNodeGuide(hasNodeInRange: boolean): void {
		let best: (typeof world.puzzleNodes)[number] | null = null;
		let bestDist = Infinity;
		const pp = world.player.position;
		for (const n of world.puzzleNodes) {
			if (n.connected || n.wave !== gameState.wave) continue;
			const d = surfaceProximity(pp, n.position);
			if (d < bestDist) { bestDist = d; best = n; }
		}
		if (!best || hasNodeInRange) {
			if (gameState.nodeGuide) gameState.nodeGuide = null;
			return;
		}
		// Screen right is the player frame's east, screen up its north.
		_guideVec.copy(best.position);
		projectToSphere(_guideVec);
		_guideVec.sub(pp);
		const { east, north } = getPlayerFrame(pp);
		const angle = Math.atan2(_guideVec.dot(north), _guideVec.dot(east));
		const prev = gameState.nodeGuide;
		if (!prev || Math.abs(prev.angle - angle) > 0.02 || Math.abs(prev.dist - bestDist) > 0.5) {
			gameState.nodeGuide = { angle, dist: bestDist };
		}
	}
	const _guideVec = new THREE.Vector3();

	function updatePuzzle(): void {
		// After the full-lattice reveal closes, solo rolls into a fresh lattice.
		// Twelve fragments take two complete runs, so the game should carry on
		// rather than leave the player on a finished wave 6.
		if (gameState.mode === 'solo' && gameState.puzzleSolved && !gameState.solveSequenceActive) {
			gameState.puzzleSolved = false;
			gameState.wave = 1;
			gameState.fragmentUnlockedForWave = 0;
			saveSoloWave(1);
			resetIdCounter();
			world.puzzleNodes = generatePuzzleNodes(1);
			sfx.waveAdvance(1);
			musicWave = 1;
			gameState.addHint('system', '⬡ A new lattice forms. Wave 1 — align it again.');
			return;
		}
		gameState.puzzleProgress = checkPuzzleProgress(world.puzzleNodes, gameState.wave);

		// Check if the current wave is solved
		if (isWaveSolved(world.puzzleNodes, gameState.wave) && !gameState.puzzleSolved) {
			// A fragment per wave, not per completed lattice.
			//
			// This used to fire only in the "all six waves done" branch below —
			// one fragment for aligning all 240 vertices. With 12 fragments in the
			// set, the meta-solve was gated behind twelve complete playthroughs.
			// Six waves per run makes it two, which is a target a player can
			// actually hold in their head.
			//
			// Guarded per wave because in multiplayer this check runs against
			// locally-predicted node state: we can see the wave complete, unlock,
			// then be corrected by a broadcast that still has a node open, and
			// reach the same wave's completion a second time.
			if (gameState.wave > gameState.fragmentUnlockedForWave) {
				gameState.fragmentUnlockedForWave = gameState.wave;
				unlockFragment();
			}

			if (gameState.wave < E8_TOTAL_WAVES) {
				// Wave complete — advance!
				const waveBonus = gameState.wave * 500;
				if (gameState.isAlive) gameState.score += waveBonus;
				gameState.wave++;
				if (gameState.mode === 'solo') saveSoloWave(gameState.wave);
				sfx.waveAdvance(gameState.wave);
				musicWave = gameState.wave;

				// Generate new puzzle nodes for the next wave
				// (preserves connected nodes from previous waves)
				resetIdCounter();
				world.puzzleNodes = generatePuzzleNodes(gameState.wave);

				// Spawn more hostile NPCs per wave for increased difficulty
				const extraNpcs = gameState.wave;
				for (let i = 0; i < extraNpcs; i++) {
					const pos = randomSpherePositionNear(world.player.position, 40, 90);
					world.npcs.push(makeHostileNpc(`npc_wave${gameState.wave}_${i}`, pos));
				}

				// Add wave-advance message. Waves are contiguous bands of the root
				// system rather than whole shells, so this no longer claims to
				// activate "shell N" — it says how much bigger the next one is.
				const nextCount = world.puzzleNodes.filter((n) => n.wave === gameState.wave).length;
				gameState.addHint('system', `⬡ Wave ${gameState.wave} — ${nextCount} vertices to align. +${waveBonus} points`);
				const threat = threatForWave(gameState.wave);
				if (threat.announce) gameState.addHint('system', `⚠ ${threat.announce}`);
				// Existing hostiles upgrade too, so the wave change is felt at once.
				for (const n of world.npcs) {
					if (n.destroyed || n.converted) continue;
					const frac = n.health / n.maxHealth;
					n.maxHealth = threat.health;
					n.health = Math.max(1, threat.health * frac);
					if (threat.blinkInterval > 0 && n.blinkTimer === undefined) n.blinkTimer = threat.blinkInterval * Math.random();
				}
			} else {
				// All E8 waves complete — full lattice solved!
				gameState.puzzleSolved = true;
				sfx.victory();
				// A finished lattice starts the next solo run from wave 1.
				if (gameState.mode === 'solo') saveSoloWave(1);
				if (gameState.isAlive) gameState.score += 5000;
				gameState.addHint('system', '✦ E8 LATTICE COMPLETE — 240 vertices aligned! +5000 points');

				// Trigger solve sequence overlay
				gameState.solveSequenceActive = true;
				gameState.solveSequenceProgress = 0;
			}
		}
	}

	function updateEntityLists(dt: number): void {
		listUpdateTimer += dt;
		if (listUpdateTimer < 0.15) return; // Update lists ~7 times/sec
		listUpdateTimer = 0;

		const pp = world.player.position;

		// Build new ID lists in single passes (avoids filter+map double iteration)
		const newAsteroidIds: string[] = [];
		for (const a of world.asteroids) {
			if (!a.destroyed && sphereDistanceSq(pp, a.position) <= RENDER_DISTANCE_SQ) {
				newAsteroidIds.push(a.id);
			}
		}

		const newNpcIds: string[] = [];
		for (const n of world.npcs) {
			if (!n.destroyed && (n.converted || sphereDistanceSq(pp, n.position) <= RENDER_DISTANCE_SQ)) {
				newNpcIds.push(n.id);
			}
		}

		const newLaserIds: string[] = [];
		for (const l of world.lasers) {
			if (l.life > 0 && sphereDistanceSq(pp, l.position) <= RENDER_DISTANCE_SQ) {
				newLaserIds.push(l.id);
			}
		}

		const newPowerUpIds: string[] = [];
		for (const p of world.powerUps) {
			if (!p.collected && sphereDistanceSq(pp, p.position) <= RENDER_DISTANCE_SQ) {
				newPowerUpIds.push(p.id);
			}
		}

		// Only reassign (trigger Svelte reactivity) if contents actually changed
		if (!idsEqual(newAsteroidIds, asteroidIds)) asteroidIds = newAsteroidIds;
		if (!idsEqual(newNpcIds, npcIds)) npcIds = newNpcIds;
		if (!idsEqual(newLaserIds, laserIds)) laserIds = newLaserIds;
		if (!idsEqual(newPowerUpIds, powerUpIds)) powerUpIds = newPowerUpIds;

		// Update other players and remove stale ones (no update in 5 seconds)
		const now = Date.now();
		world.otherPlayers = world.otherPlayers.filter((p) => now - p.lastUpdate < 5000);
		const newOtherPlayerIds: string[] = [];
		for (const p of world.otherPlayers) {
			if (sphereDistanceSq(pp, p.position) <= RENDER_DISTANCE_SQ) {
				newOtherPlayerIds.push(p.id);
			}
		}
		if (!idsEqual(newOtherPlayerIds, otherPlayerIds)) otherPlayerIds = newOtherPlayerIds;
	}

	/** Fast shallow array comparison for ID lists */
	function idsEqual(a: string[], b: string[]): boolean {
		if (a.length !== b.length) return false;
		for (let i = 0; i < a.length; i++) {
			if (a[i] !== b[i]) return false;
		}
		return true;
	}

	function syncMultiplayer(dt: number): void {
		sendTimer += dt;
		if (sendTimer > 0.05) {
			sendTimer = 0;
			sendPosition();
		}
	}

	// Separate timer for power-up spawning (faster than general respawn)
	let powerUpSpawnTimer = 0;
	const MAX_POWERUPS = 80;
	const POWERUP_SPAWN_INTERVAL = 8; // seconds between spawn checks
	const POWERUP_MIN_DIST = 8; // don't spawn directly on top of player
	const POWERUP_TYPES: ('health' | 'speed' | 'multishot' | 'shield')[] = ['health', 'speed', 'multishot', 'shield'];

	function respawnEntities(dt: number): void {
		spawnTimer += dt;
		if (spawnTimer < 6) return;
		spawnTimer = 0;

		// Respawn destroyed asteroids on random sphere positions
		const deadAst = world.asteroids.filter((a) => a.destroyed);
		for (const ast of deadAst.slice(0, 3)) {
			ast.destroyed = false;
			ast.health = ast.maxHealth;
			const pos = randomSpherePositionNear(world.player.position, 35, 100);
			ast.position.copy(pos);
		}

		// Spawn new hostile NPCs if too few hostile ones remain (scales with wave)
		const minHostile = threatForWave(gameState.wave).minHostile;
		const hostileNpcs = world.npcs.filter((n) => !n.destroyed && !n.converted && n.conversionProgress === 0);
		if (hostileNpcs.length < minHostile) {
			// Add a new hostile NPC far from the player (off-screen)
			const pos = randomSpherePositionNear(world.player.position, 55, 100);
			world.npcs.push(makeHostileNpc(`npc_${Date.now()}_${Math.random().toString(36).slice(2)}`, pos));
		}

		// Recycle collected power-ups — reposition them away from the player
		const collected = world.powerUps.filter((p) => p.collected);
		for (const pu of collected.slice(0, 3)) {
			pu.collected = false;
			pu.type = POWERUP_TYPES[Math.floor(Math.random() * POWERUP_TYPES.length)];
			const pos = randomSpherePositionNear(world.player.position, POWERUP_MIN_DIST, 80);
			pu.position.copy(pos);
			pu.bobPhase = Math.random() * Math.PI * 2;
		}
	}

	/** Spawn brand-new power-ups over time, similar to how satellites appear */
	function spawnNewPowerUps(dt: number): void {
		powerUpSpawnTimer += dt;
		if (powerUpSpawnTimer < POWERUP_SPAWN_INTERVAL) return;
		powerUpSpawnTimer = 0;

		// Count active (uncollected) power-ups
		const activeCount = world.powerUps.filter((p) => !p.collected).length;
		if (activeCount >= MAX_POWERUPS) return;

		// Spawn 1-3 new power-ups each cycle
		const spawnCount = 1 + Math.floor(Math.random() * 3);
		for (let i = 0; i < spawnCount && (activeCount + i) < MAX_POWERUPS; i++) {
			// Can appear on screen (min dist 8) but not directly on the player
			const pos = randomSpherePositionNear(world.player.position, POWERUP_MIN_DIST, 60);
			world.powerUps.push({
				id: `pwr_${Date.now()}_${Math.random().toString(36).slice(2)}`,
				position: pos,
				type: POWERUP_TYPES[Math.floor(Math.random() * POWERUP_TYPES.length)],
				radius: 0.8,
				collected: false,
				bobPhase: Math.random() * Math.PI * 2
			});
		}
	}

	function checkGameOver(): void {
		if (gameState.health <= 0 && !gameState.multiplayerDead) {
			gameState.health = 0;
			sfx.death();

			// Capture final stats before reset (for death screen + leaderboard)
			gameState.finalScore = gameState.score;
			gameState.finalWave = gameState.wave;

			// Submit solo high score to leaderboard (also fetches top scores even if score is 0)
			if (gameState.mode === 'solo') {
				submitSoloScore(gameState.score, gameState.wave);
			}

			// Reset score after capturing finals. Solo keeps its wave (a death
			// is a setback, not a wipe); multiplayer's wave is the server's.
			gameState.score = 0;
			if (gameState.mode !== 'solo') {
				gameState.wave = 1;
				gameState.puzzleProgress = 0;
				gameState.puzzleSolved = false;
			}

			// Start death replay — camera will replay last 5 seconds while overlay fades in
			deathReplay.startReplay();

			if (gameState.mode === 'multiplayer') {
				// In multiplayer, show the death screen instead of full game-over.
				// Stay connected so we receive room-stats and can rejoin.
				gameState.multiplayerDead = true;
			} else {
				// Solo mode: flag death for the replay, phase changes after replay
				gameState.multiplayerDead = true;
			}
		}
	}
</script>

<!-- Camera -->
<FollowCamera />

<!-- Lighting — sun-like directional for sphere surface visibility -->
<T.AmbientLight intensity={0.15} color="#334466" />
<T.DirectionalLight position={[120, 80, 160]} intensity={0.8} color="#ffffee" />
<T.DirectionalLight position={[-80, -40, 80]} intensity={0.25} color="#4466aa" />
<T.PointLight position={[0, 0, 0]} intensity={0.3} color="#6688ff" distance={SPHERE_RADIUS * 1.2} />

<!-- Fog for depth — tuned for sphere radius so horizon is visible -->
<T.FogExp2 args={['#000811', 0.004]} attach="fog" />

<!-- Background stars -->
<Starfield count={2500} />

<!-- Sphere surface — visible planet ground with grid lines -->
<SphereSurface />

<!-- Hex grid (strategic area) -->
<HexGrid />

<!-- Player ship -->
<PlayerShip />

<!-- Ship explosion debris on death -->
<ShipExplosion />

<!-- Other players -->
{#each otherPlayerIds as id (id)}
	<OtherPlayerShip {id} />
{/each}

<!-- Asteroids -->
{#each asteroidIds as id (id)}
	<Asteroid {id} />
{/each}

<!-- NPCs -->
{#each npcIds as id (id)}
	<NpcShip {id} />
{/each}

<!-- Lasers -->
{#each laserIds as id (id)}
	<LaserBeam {id} />
{/each}

<!-- Power-ups -->
{#each powerUpIds as id (id)}
	<PowerUp {id} />
{/each}

<!-- Puzzle structure -->
<PuzzleStructure />

<!-- Score popups -->
{#each scorePopups as popup (popup.id)}
	<ScorePopup
		x={popup.x}
		y={popup.y}
		z={popup.z}
		points={popup.points}
		onComplete={() => removeScorePopup(popup.id)}
	/>
{/each}
