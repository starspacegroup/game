<script lang="ts">
	// Every puzzle node in two draw calls. There are 240 of them by wave 6, so a
	// component with its own meshes per node costs hundreds of draws.
	import { T, useTask } from '@threlte/core';
	import * as THREE from 'three';
	import { world, surfaceProximity, nodeInteractRange } from '$lib/game/world';
	import { gameState } from '$lib/stores/gameState.svelte';

	const MAX_NODES = 256; // the E8 root system has 240
	const MAX_RINGS = 8;

	const core = new THREE.InstancedMesh(
		new THREE.IcosahedronGeometry(2.0, 1),
		new THREE.MeshBasicMaterial(),
		MAX_NODES
	);
	const field = new THREE.InstancedMesh(
		new THREE.IcosahedronGeometry(3.5, 0),
		new THREE.MeshBasicMaterial({ wireframe: true, transparent: true, opacity: 0.35, depthWrite: false }),
		MAX_NODES
	);
	const rings = new THREE.InstancedMesh(
		new THREE.TorusGeometry(4.6, 0.22, 8, 32),
		new THREE.MeshBasicMaterial({ color: '#00ffcc', transparent: true, opacity: 0.8, depthWrite: false }),
		MAX_RINGS
	);
	// One light that moves. Adding and removing lights makes the GPU rebuild
	// shaders in the middle of play.
	const light = new THREE.PointLight('#44aaff', 0, 40);

	const white = new THREE.Color('#ffffff');
	const lockedTint = new THREE.Color('#44aaff');
	const colors = new Map<string, { base: THREE.Color; locked: THREE.Color }>();
	function colorsFor(hex: string) {
		let c = colors.get(hex);
		if (!c) {
			const base = new THREE.Color(hex);
			c = { base, locked: base.clone().lerp(lockedTint, 0.5) };
			colors.set(hex, c);
		}
		return c;
	}

	const dummy = new THREE.Object3D();
	const color = new THREE.Color();
	// The colour attribute must exist before the first draw compiles the shader.
	for (let i = 0; i < MAX_NODES; i++) {
		core.setColorAt(i, white);
		field.setColorAt(i, white);
	}
	for (const mesh of [core, field, rings]) {
		mesh.count = 0;
		mesh.frustumCulled = false;
	}

	let phase = 0;
	let spinX = 0;
	let spinY = 0;

	useTask((delta) => {
		phase += delta;
		spinX += delta * 0.3;
		spinY += delta * 0.5;

		const nodes = world.puzzleNodes;
		const count = Math.min(nodes.length, MAX_NODES);
		const solving = gameState.solveSequenceActive;
		let ringCount = 0;
		let lightIntensity = 0;

		for (let i = 0; i < count; i++) {
			const node = nodes[i];
			const locked = node.connected || node.wave < gameState.wave;
			const near =
				surfaceProximity(world.player.position, node.position) <=
				nodeInteractRange(world.player.radius, node.radius);
			const canInteract = node.wave === gameState.wave && !node.connected && near;

			let scale = locked ? 1.1 : 0.85;
			if (canInteract) scale = 0.8 + Math.sin(phase * 3) * 0.3;
			if (solving) scale = 1.3 + Math.sin(phase * 6 + i) * 0.4;

			dummy.position.copy(node.position);
			dummy.rotation.set(spinX, spinY, 0);
			dummy.scale.setScalar(scale);
			dummy.updateMatrix();
			core.setMatrixAt(i, dummy.matrix);
			field.setMatrixAt(i, dummy.matrix);

			const c = colorsFor(node.color);
			const tint = solving ? white : locked ? c.locked : c.base;
			// Brightness stands in for opacity: the scene behind is nearly black.
			const coreLevel = solving ? 0.9 : locked ? 0.85 : canInteract ? 0.95 : 0.62;
			const fieldLevel = solving ? 1 : canInteract ? 1 : 0.57;
			core.setColorAt(i, color.copy(tint).multiplyScalar(coreLevel));
			field.setColorAt(i, color.copy(tint).multiplyScalar(fieldLevel));

			if (canInteract && ringCount < MAX_RINGS) {
				// The ring closes on the node as the node closes on its slot.
				const gap = node.targetPosition ? node.position.distanceTo(node.targetPosition) : 0;
				const aligned = Math.max(0, Math.min(1, 1 - (gap - 8) / 32));
				dummy.rotation.set(spinX, spinY, 0);
				dummy.scale.setScalar(scale * (1.7 - aligned * 0.7));
				dummy.updateMatrix();
				rings.setMatrixAt(ringCount++, dummy.matrix);
				light.position.copy(node.position);
				light.color.copy(c.base);
				light.distance = 40;
				lightIntensity = 2;
			} else if (locked && near && lightIntensity === 0) {
				light.position.copy(node.position);
				light.color.copy(lockedTint);
				light.distance = 25;
				lightIntensity = 1.5;
			}
		}

		light.intensity = lightIntensity;
		core.count = field.count = count;
		rings.count = ringCount;
		core.instanceMatrix.needsUpdate = true;
		field.instanceMatrix.needsUpdate = true;
		rings.instanceMatrix.needsUpdate = true;
		core.instanceColor!.needsUpdate = true;
		field.instanceColor!.needsUpdate = true;
	});
</script>

<T is={core} />
<T is={field} />
<T is={rings} />
<T is={light} />
