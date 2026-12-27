<script lang="ts">
	import { Canvas } from '@threlte/core';
	import { WebGLRenderer } from 'three';
	import GameWorld from './GameWorld.svelte';
	import AdaptiveQuality from './AdaptiveQuality.svelte';
	import { initialQuality, ratioOf } from '$lib/game/quality';
	import { gameState } from '$lib/stores/gameState.svelte';

	const ratio = ratioOf(initialQuality(window.devicePixelRatio, gameState.isMobile));

	// Smoothing edges costs a phone much and shows little on a dense screen.
	function createRenderer(canvas: HTMLCanvasElement) {
		return new WebGLRenderer({
			canvas,
			alpha: true,
			antialias: window.devicePixelRatio < 2,
			powerPreference: 'high-performance'
		});
	}
</script>

<div class="game-canvas">
	<Canvas dpr={ratio} {createRenderer}>
		<AdaptiveQuality />
		<GameWorld />
	</Canvas>
</div>

<style>
	.game-canvas {
		width: 100%;
		height: 100%;
		position: absolute;
		top: 0;
		left: 0;
	}
</style>
