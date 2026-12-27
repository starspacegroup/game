<script module lang="ts">
	import * as SHARED from 'three';

	// One copy of each shape for every ship.
	const bodyGeometry = new SHARED.ConeGeometry(0.5, 1.8, 4);
	const outlineGeometry = new SHARED.WireframeGeometry(new SHARED.ConeGeometry(0.6, 2.0, 4));
	const wingGeometry = new SHARED.BoxGeometry(0.8, 0.06, 0.4);
	const signalGeometry = new SHARED.RingGeometry(0.8, 1.0, 16);
	const coreGeometry = new SHARED.SphereGeometry(0.3, 8, 8);
	const barGeometry = new SHARED.PlaneGeometry(1.8, 0.16);
	const convertingGeometry = new SHARED.RingGeometry(1.2, 1.5, 8);
</script>

<script lang="ts">
	import { T, useTask } from '@threlte/core';
	import * as THREE from 'three';
	import { world, getSphereOrientation } from '$lib/game/world';

	interface Props {
		id: string;
	}

	let { id }: Props = $props();
	let group: THREE.Group | undefined = $state();
	let glowPhase = Math.random() * Math.PI * 2;
	let glowIntensity = $state(0.6);
	let dataStreamPhase = $state(0);

	let cachedIndex = world.npcs.findIndex((n) => n.id === id);

	// Track conversion state for reactive visuals
	let isConverted = $state(false);
	let conversionProgress = $state(0);
	let hullFrac = $state(1);

	// Cached objects for per-frame updates (avoid allocations)
	const _facingAxis = new THREE.Vector3(0, 0, 1);
	const _facingQuat = new THREE.Quaternion();
	const _debugPositions = new Float32Array(6);
	let _debugAttr: THREE.BufferAttribute | null = null;

	// Link from a converted satellite to the node it is working. Was labelled
	// "Debug" and drawn 1px cyan, most of it behind the surface shell, so it read
	// as nothing — you could not tell a satellite on task from one drifting.
	let linkGeometry: THREE.BufferGeometry | undefined = $state();
	let hasTargetLine = $state(false);

	useTask((delta) => {
		if (cachedIndex < 0) cachedIndex = world.npcs.findIndex((n) => n.id === id);
		const data = world.npcs[cachedIndex];
		if (!group || !data || data.destroyed) return;

		// Position on sphere surface and orient tangent to sphere
		group.position.copy(data.position);
		group.quaternion.copy(getSphereOrientation(data.position));
		// Apply facing rotation in tangent plane
		_facingQuat.setFromAxisAngle(_facingAxis, data.rotation.z);
		group.quaternion.multiply(_facingQuat);

		// Hull bar: only for damaged hostiles
		const frac = data.maxHealth > 0 ? data.health / data.maxHealth : 1;
		if (Math.abs(frac - hullFrac) > 0.01) hullFrac = frac;

		// Update conversion state
		isConverted = data.converted;
		conversionProgress = data.conversionProgress;

		// Pulsing glow animation
		glowPhase += delta * (isConverted ? 2 : 3);
		
		if (isConverted) {
			// Friendly pulse - calm cyan/green glow
			glowIntensity = 0.4 + Math.sin(glowPhase) * 0.2;
			// Data stream animation
			dataStreamPhase += delta * 5;

			// Draw the link to the node this satellite is working
			const targetNode = data.targetNodeId ? world.puzzleNodes.find(n => n.id === data.targetNodeId) : null;
			if (targetNode) {
				_debugPositions[0] = data.position.x;
				_debugPositions[1] = data.position.y;
				_debugPositions[2] = data.position.z;
				_debugPositions[3] = targetNode.position.x;
				_debugPositions[4] = targetNode.position.y;
				_debugPositions[5] = targetNode.position.z;
				if (!linkGeometry) {
					linkGeometry = new THREE.BufferGeometry();
					_debugAttr = new THREE.BufferAttribute(_debugPositions, 3);
					linkGeometry.setAttribute('position', _debugAttr);
				}
				_debugAttr!.needsUpdate = true;
				hasTargetLine = true;
			} else {
				hasTargetLine = false;
			}
		} else if (conversionProgress > 0) {
			// Converting - rapid flickering
			glowIntensity = 0.5 + Math.sin(glowPhase * 10) * 0.5;
		} else {
			// Hostile pulse - aggressive red glow
			glowIntensity = 0.6 + Math.sin(glowPhase) * 0.3;
		}
	});

	// Derive colors based on conversion state
	const hostileHue = Math.random() * 30;
	let bodyColor = $derived(isConverted ? '#00cc88' : (conversionProgress > 0 ? '#88aa44' : `hsl(${hostileHue}, 80%, 45%)`));
	let emissiveColor = $derived(isConverted ? '#00ffaa' : (conversionProgress > 0 ? '#aaff00' : '#ff2200'));
	let wireframeColor = $derived(isConverted ? '#00ffcc' : (conversionProgress > 0 ? '#ccff00' : '#ff4422'));
</script>

<T.Group bind:ref={group}>
	<!-- Main body -->
	<T.Mesh rotation.x={Math.PI}>
		<T is={bodyGeometry} dispose={false} />
		<T.MeshStandardMaterial
			color={bodyColor}
			emissive={emissiveColor}
			emissiveIntensity={glowIntensity}
			metalness={0.6}
			roughness={0.4}
		/>
	</T.Mesh>
	<!-- Wireframe targeting/data indicator -->
	<T.LineSegments rotation.x={Math.PI}>
		<T is={outlineGeometry} dispose={false} />
		<T.LineBasicMaterial color={wireframeColor} transparent opacity={isConverted ? 0.7 : 0.5} />
	</T.LineSegments>
	<!-- Wings/Solar panels -->
	<T.Mesh position={[-0.8, -0.2, 0]}>
		<T is={wingGeometry} dispose={false} />
		<T.MeshStandardMaterial 
			color={isConverted ? '#006644' : '#442200'} 
			emissive={isConverted ? '#00ff88' : '#ff3311'} 
			emissiveIntensity={0.4} 
		/>
	</T.Mesh>
	<T.Mesh position={[0.8, -0.2, 0]}>
		<T is={wingGeometry} dispose={false} />
		<T.MeshStandardMaterial 
			color={isConverted ? '#006644' : '#442200'} 
			emissive={isConverted ? '#00ff88' : '#ff3311'} 
			emissiveIntensity={0.4} 
		/>
	</T.Mesh>
	
	{#if isConverted}
		<!-- Data transmission ring - shows the NPC is transmitting hints -->
		<T.Mesh
			rotation.x={Math.PI / 2}
			position.y={-0.5}
			scale={1 + Math.sin(dataStreamPhase) * 0.22}
		>
			<T is={signalGeometry} dispose={false} />
			<T.MeshBasicMaterial color="#00ffaa" transparent opacity={0.3 + Math.sin(dataStreamPhase * 2) * 0.2} side={2} />
		</T.Mesh>
		<!-- Inner data core glow -->
		<T.Mesh>
			<T is={coreGeometry} dispose={false} />
			<T.MeshBasicMaterial color="#00ffcc" transparent opacity={0.5 + Math.sin(dataStreamPhase * 3) * 0.3} />
		</T.Mesh>
	{/if}
	
	{#if !isConverted && conversionProgress === 0 && hullFrac < 0.999}
		<!-- Hull bar: later waves take several hits, so show the damage landing -->
		<T.Mesh position={[0, 1.6, 0.2]}>
			<T is={barGeometry} dispose={false} />
			<T.MeshBasicMaterial color="#330800" transparent opacity={0.7} side={2} />
		</T.Mesh>
		<T.Mesh position={[-0.9 + 0.9 * hullFrac, 1.6, 0.21]} scale.x={Math.max(0.001, hullFrac)}>
			<T is={barGeometry} dispose={false} />
			<T.MeshBasicMaterial color="#ff5522" side={2} />
		</T.Mesh>
	{/if}

	{#if conversionProgress > 0 && !isConverted}
		<!-- Conversion effect - spinning data particles -->
		<T.Mesh rotation.z={dataStreamPhase * 2}>
			<T is={convertingGeometry} dispose={false} />
			<T.MeshBasicMaterial color="#aaff00" transparent opacity={conversionProgress * 0.8} side={2} />
		</T.Mesh>
	{/if}
</T.Group>

<!-- Allied green, matching the satellite itself, so the eye connects the two.
     linewidth is not honoured by WebGL, so brightness is the only lever here. -->
{#if isConverted && hasTargetLine && linkGeometry}
	<T.Line>
		<T is={linkGeometry} />
		<T.LineBasicMaterial color="#00ff88" transparent opacity={0.55} />
	</T.Line>
{/if}
