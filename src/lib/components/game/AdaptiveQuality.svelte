<script lang="ts">
	import { useTask, useThrelte } from '@threlte/core';
	import { initialQuality, ratioOf, step } from '$lib/game/quality';
	import { gameState } from '$lib/stores/gameState.svelte';

	const { dpr } = useThrelte();
	let quality = initialQuality(window.devicePixelRatio, gameState.isMobile);
	dpr.set(ratioOf(quality));

	useTask((delta) => {
		if (gameState.phase !== 'playing' || document.hidden) return;
		const level = quality.level;
		quality = step(quality, delta * 1000);
		if (quality.level !== level) dpr.set(ratioOf(quality));
	});
</script>
