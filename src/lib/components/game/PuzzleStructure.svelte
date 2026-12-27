<script lang="ts">
	import { T, useTask } from '@threlte/core';
	import * as THREE from 'three';
	import { world } from '$lib/game/world';
	import { gameState } from '$lib/stores/gameState.svelte';
	import { getPuzzleConnections } from '$lib/game/puzzle';
	import PuzzleNodes from './PuzzleNodes.svelte';

	/** A line set whose buffer is written in place, not replaced. */
	function lineSet(points: number): THREE.BufferGeometry {
		const geometry = new THREE.BufferGeometry();
		const attribute = new THREE.BufferAttribute(new Float32Array(points * 3), 3);
		attribute.setUsage(THREE.DynamicDrawUsage);
		geometry.setAttribute('position', attribute);
		geometry.setDrawRange(0, 0);
		// The lattice surrounds the player, so culling it never saves anything.
		geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1000);
		return geometry;
	}

	let lineGeometry = $state.raw<THREE.BufferGeometry>();
	let targetLineGeometry = $state.raw<THREE.BufferGeometry>();
	let connectedLineGeometry = $state.raw<THREE.BufferGeometry>();
	/** Node → its own slot, for the node the player can currently align. */
	const tetherGeometry = lineSet(2);
	let updateTimer = 0;

	/** The slot the actionable node is heading for, so it can be marked. */
	let slotMarker = $state.raw<{ x: number; y: number; z: number } | null>(null);

	/**
	 * Edge pairs for the current wave; recomputed when the wave changes. A plain
	 * array on purpose: there are 6,720 of them by wave 6, and reading them
	 * through a reactive proxy took a tenth of each frame.
	 */
	let connections: [number, number][] = [];
	let edgeCount = $state(0);

	/**
	 * Everything here is drawn *inside* the sphere and viewed through the surface
	 * shell, which passes about 28% (SphereSurface's solid shell is opacity 0.72).
	 * So an opacity set by eye against a black background lands at roughly a
	 * quarter of itself in game. These were 0.16 / 0.2 / 0.5 — about 4%, 6% and
	 * 14% once transmitted, which is why the lattice the player is assembling was
	 * not legible even after the nodes themselves became visible.
	 *
	 * The ghost is the *goal*: the finished shape, drawn at every node's target.
	 * It should be the thing you notice first and the reason the puzzle reads as
	 * a puzzle rather than as scattered glowing objects.
	 */
	const GHOST_OPACITY = 0.5;
	const ACTIVE_EDGE_OPACITY = 0.42;
	const LOCKED_EDGE_BASE = 0.72;

	/**
	 * A flat opacity cannot work here: the 4_21 polytope's edge count explodes as
	 * waves reveal it — 55 edges on wave 1, then 326 / 896 / 2088 / 3891 / 6720.
	 * Alpha accumulates wherever lines overlap, so a value that reads as a clean
	 * lattice on wave 1 is a solid mass by wave 6.
	 *
	 * Scale by 1/sqrt(count) against the wave-1 count to hold perceived density
	 * roughly flat, with floors so the structure never disappears entirely. Early
	 * waves get a bright, readable goal shape — which is when the player is still
	 * working out what the puzzle is — and later waves settle into a scaffold.
	 */
	const EDGE_REFERENCE = 55;
	const densityScale = $derived(
		Math.min(1, Math.sqrt(EDGE_REFERENCE / Math.max(1, edgeCount)))
	);

	const ghostOpacity = $derived(Math.max(0.1, GHOST_OPACITY * densityScale));
	const activeEdgeOpacity = $derived(Math.max(0.12, ACTIVE_EDGE_OPACITY * densityScale));

	/**
	 * Locked edges brighten as the wave fills in, so completing it looks like the
	 * structure resolving rather than a counter incrementing. Floored higher than
	 * the others — these are the payoff, and the ones worth seeing.
	 */
	const lockedEdgeOpacity = $derived(
		Math.min(1, Math.max(0.3, LOCKED_EDGE_BASE * densityScale) + gameState.puzzleProgress * 0.25)
	);

	let builtFor: unknown;
	let lastWave = 0;

	function rebuild(nodes: typeof world.puzzleNodes): void {
		connections = getPuzzleConnections(nodes, gameState.wave).filter(
			([a, b]) => a < nodes.length && b < nodes.length
		);
		edgeCount = connections.length;
		lineGeometry?.dispose();
		connectedLineGeometry?.dispose();
		targetLineGeometry?.dispose();
		lineGeometry = lineSet(edgeCount * 2);
		connectedLineGeometry = lineSet(edgeCount * 2);
		targetLineGeometry = lineSet(edgeCount * 2);

		// The goal shape only changes with the nodes, so it is written once.
		const target = targetLineGeometry.attributes.position.array as Float32Array;
		let o = 0;
		for (const [a, b] of connections) {
			const ta = nodes[a].targetPosition;
			const tb = nodes[b].targetPosition;
			target[o++] = ta.x; target[o++] = ta.y; target[o++] = ta.z;
			target[o++] = tb.x; target[o++] = tb.y; target[o++] = tb.z;
		}
		targetLineGeometry.setDrawRange(0, edgeCount * 2);
		builtFor = nodes;
		lastWave = gameState.wave;
	}

	useTask((delta) => {
		const nodes = world.puzzleNodes;
		if (nodes.length === 0) return;

		// The tether tracks a moving node, so it updates every frame — it is two
		// points, unlike the edge rewrite below which is throttled.
		const activeId = gameState.nodeInRange?.id;
		const active = activeId ? nodes.find((n) => n.id === activeId) : undefined;
		if (active && !active.connected) {
			const t = active.targetPosition;
			const attribute = tetherGeometry.attributes.position as THREE.BufferAttribute;
			attribute.setXYZ(0, active.position.x, active.position.y, active.position.z);
			attribute.setXYZ(1, t.x, t.y, t.z);
			attribute.needsUpdate = true;
			tetherGeometry.setDrawRange(0, 2);
			if (!slotMarker || slotMarker.x !== t.x || slotMarker.y !== t.y || slotMarker.z !== t.z) {
				slotMarker = { x: t.x, y: t.y, z: t.z };
			}
		} else if (slotMarker) {
			slotMarker = null;
			tetherGeometry.setDrawRange(0, 0);
		}

		// Only update geometry 5 times per second
		updateTimer += delta;
		if (updateTimer < 0.2 && builtFor === nodes) return;
		updateTimer = 0;

		if (builtFor !== nodes || gameState.wave !== lastWave) rebuild(nodes);

		// Separate edges into connected (locked) and active (being aligned)
		const locked = connectedLineGeometry!.attributes.position.array as Float32Array;
		const open = lineGeometry!.attributes.position.array as Float32Array;
		let l = 0;
		let o = 0;
		for (const [a, b] of connections) {
			const pa = nodes[a].position;
			const pb = nodes[b].position;
			if (nodes[a].connected && nodes[b].connected) {
				locked[l++] = pa.x; locked[l++] = pa.y; locked[l++] = pa.z;
				locked[l++] = pb.x; locked[l++] = pb.y; locked[l++] = pb.z;
			} else {
				open[o++] = pa.x; open[o++] = pa.y; open[o++] = pa.z;
				open[o++] = pb.x; open[o++] = pb.y; open[o++] = pb.z;
			}
		}
		lineGeometry!.setDrawRange(0, o / 3);
		connectedLineGeometry!.setDrawRange(0, l / 3);
		lineGeometry!.attributes.position.needsUpdate = true;
		connectedLineGeometry!.attributes.position.needsUpdate = true;
	});
</script>

<PuzzleNodes />

<!-- Tether from the actionable node to the slot it is travelling to. Nothing
     previously showed an individual node's destination — the ghost wireframe
     draws slot-to-slot edges, which is the finished shape, not where this node
     is going. -->
<T.LineSegments>
	<T is={tetherGeometry} />
	<T.LineBasicMaterial color="#00ffcc" transparent opacity={0.75} />
</T.LineSegments>

<!-- The slot itself, so the destination is a place and not just a line end. -->
{#if slotMarker}
	<T.Mesh position={[slotMarker.x, slotMarker.y, slotMarker.z]}>
		<T.IcosahedronGeometry args={[2.6, 0]} />
		<T.MeshBasicMaterial color="#00ffcc" transparent opacity={0.28} wireframe />
	</T.Mesh>
{/if}

<!-- Active edges (current wave, not yet locked) -->
{#if lineGeometry}
	<T.LineSegments>
		<T is={lineGeometry} />
		<T.LineBasicMaterial color="#ffffff" transparent opacity={gameState.solveSequenceActive ? 0.9 : activeEdgeOpacity} />
	</T.LineSegments>
{/if}

<!-- Connected edges (locked from solved waves) -->
{#if connectedLineGeometry}
	<T.LineSegments>
		<T is={connectedLineGeometry} />
		<T.LineBasicMaterial color={gameState.solveSequenceActive ? '#ffffff' : '#44aaff'} transparent opacity={gameState.solveSequenceActive ? 1 : lockedEdgeOpacity} />
	</T.LineSegments>
{/if}

<!-- Ghost target wireframe (guides) -->
{#if targetLineGeometry}
	<T.LineSegments>
		<T is={targetLineGeometry} />
		<!-- The goal shape. Was 0.08, then 0.16 — both effectively invisible once
		     the surface shell takes its ~72%. This is the only thing on screen
		     that says what the player is assembling, so it is drawn to be seen. -->
		<T.LineBasicMaterial color="#4488ff" transparent opacity={gameState.solveSequenceActive ? 0.7 : ghostOpacity} />
	</T.LineSegments>
{/if}
