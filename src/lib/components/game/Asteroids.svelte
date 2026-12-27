<script lang="ts">
	// All asteroids in one draw call.
	import { T, useTask } from '@threlte/core';
	import * as THREE from 'three';
	import { world, getSphereOrientation, sphereDistanceSq } from '$lib/game/world';
	import { RENDER_DISTANCE_SQ } from '$lib/game/render';

	const MAX = 1024;
	const mesh = new THREE.InstancedMesh(
		new THREE.IcosahedronGeometry(1, 0),
		new THREE.MeshLambertMaterial({ emissive: '#222222', emissiveIntensity: 0.05, flatShading: true }),
		MAX
	);
	const dummy = new THREE.Object3D();
	const spin = new THREE.Quaternion();
	const euler = new THREE.Euler();
	const color = new THREE.Color();
	for (let i = 0; i < MAX; i++) mesh.setColorAt(i, color);
	mesh.count = 0;
	mesh.frustumCulled = false;

	/** A grey that stays the same for one asteroid, from its id. */
	const shades = new Map<string, number>();
	function shade(id: string): number {
		let v = shades.get(id);
		if (v === undefined) {
			v = 0.25 + Math.random() * 0.2;
			shades.set(id, v);
		}
		return v;
	}

	useTask(() => {
		const player = world.player.position;
		let n = 0;
		for (const a of world.asteroids) {
			if (a.destroyed || n >= MAX || sphereDistanceSq(player, a.position) > RENDER_DISTANCE_SQ) continue;
			dummy.position.copy(a.position);
			dummy.quaternion.copy(getSphereOrientation(a.position));
			euler.set(a.rotation.x, a.rotation.y, 0);
			dummy.quaternion.multiply(spin.setFromEuler(euler));
			dummy.scale.setScalar(a.radius);
			dummy.updateMatrix();
			mesh.setMatrixAt(n, dummy.matrix);
			mesh.setColorAt(n, color.setHSL(0, 0, shade(a.id), THREE.SRGBColorSpace));
			n++;
		}
		mesh.count = n;
		mesh.instanceMatrix.needsUpdate = true;
		mesh.instanceColor!.needsUpdate = true;
	});
</script>

<T is={mesh} />
