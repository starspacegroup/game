<script lang="ts">
	// All shots in three draw calls. Shots live for two seconds, so a mesh per
	// shot meant a steady stream of GPU buffers being made and thrown away.
	import { T, useTask } from '@threlte/core';
	import * as THREE from 'three';
	import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
	import { world, getSphereOrientation, getTangentFrame, sphereDistanceSq } from '$lib/game/world';
	import { RENDER_DISTANCE_SQ } from '$lib/game/render';

	const MAX = 512;

	function box(x: number, w: number, h: number, d: number, hex: string): THREE.BufferGeometry {
		const g = new THREE.BoxGeometry(w, h, d).translate(x, 0, 0);
		const c = new THREE.Color(hex);
		const colors = new Float32Array(g.attributes.position.count * 3);
		for (let i = 0; i < colors.length; i += 3) colors.set([c.r, c.g, c.b], i);
		g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
		return g;
	}

	// The player's "data beam": a core and three packet segments.
	const beam = new THREE.InstancedMesh(
		mergeGeometries([
			box(0, 1.8, 0.15, 0.15, '#00ffcc'),
			box(-0.5, 0.3, 0.25, 0.08, '#00ff88'),
			box(0.1, 0.2, 0.22, 0.08, '#00ff88'),
			box(0.5, 0.35, 0.28, 0.08, '#00ff88')
		]),
		new THREE.MeshBasicMaterial({ vertexColors: true }),
		MAX
	);
	const halo = new THREE.InstancedMesh(
		new THREE.BoxGeometry(2.0, 0.35, 0.05),
		new THREE.MeshBasicMaterial({ color: '#00ff88', transparent: true, opacity: 0.2, depthWrite: false }),
		MAX
	);
	const enemy = new THREE.InstancedMesh(
		new THREE.BoxGeometry(1.2, 0.1, 0.1),
		new THREE.MeshBasicMaterial({ color: '#ff4444' }),
		MAX
	);
	for (const mesh of [beam, halo, enemy]) {
		mesh.count = 0;
		mesh.frustumCulled = false;
	}

	const dummy = new THREE.Object3D();
	const turn = new THREE.Quaternion();
	const axis = new THREE.Vector3(0, 0, 1);

	useTask(() => {
		const player = world.player.position;
		let mine = 0;
		let theirs = 0;
		for (const laser of world.lasers) {
			if (laser.life <= 0 || sphereDistanceSq(player, laser.position) > RENDER_DISTANCE_SQ) continue;
			dummy.position.copy(laser.position);
			dummy.quaternion.copy(getSphereOrientation(laser.position));
			const { east, north } = getTangentFrame(laser.position);
			turn.setFromAxisAngle(axis, Math.atan2(laser.direction.dot(north), laser.direction.dot(east)));
			dummy.quaternion.multiply(turn);
			dummy.updateMatrix();
			if (laser.owner === 'player') {
				if (mine >= MAX) continue;
				beam.setMatrixAt(mine, dummy.matrix);
				halo.setMatrixAt(mine, dummy.matrix);
				mine++;
			} else if (theirs < MAX) {
				enemy.setMatrixAt(theirs++, dummy.matrix);
			}
		}
		beam.count = halo.count = mine;
		enemy.count = theirs;
		beam.instanceMatrix.needsUpdate = true;
		halo.instanceMatrix.needsUpdate = true;
		enemy.instanceMatrix.needsUpdate = true;
	});
</script>

<T is={beam} />
<T is={halo} />
<T is={enemy} />
