<script lang="ts">
	import { gameState } from '$lib/stores/gameState.svelte';
	import { TOTAL_FRAGMENTS } from '$lib/game/fragments';
	import type { FragmentData } from '$lib/game/fragments';

	// Shows each fragment as it is recovered (once per finished game). Before
	// this, the only in-game sign was a hint line pointing at /secrets.
	let shown = $state<FragmentData | null>(null);
	let lastId: string | null = null;
	let timer: ReturnType<typeof setTimeout> | null = null;

	$effect(() => {
		const f = gameState.lastUnlockedFragment;
		// The full-lattice SolveReveal already presents its fragment.
		if (!f || f.id === lastId || gameState.solveSequenceActive) return;
		lastId = f.id;
		shown = f;
		if (timer) clearTimeout(timer);
		timer = setTimeout(() => (shown = null), 9000);
	});

	function dismiss(): void {
		shown = null;
		if (timer) clearTimeout(timer);
	}

	// A small glyph from the fragment's own parameters, so each one looks distinct.
	function glyphPath(p: number[]): string {
		const pts: string[] = [];
		const n = 5 + Math.floor((p[0] ?? 0.5) * 7);
		for (let i = 0; i <= n * 2; i++) {
			const a = (i / (n * 2)) * Math.PI * 2 + (p[1] ?? 0) * Math.PI;
			const r = i % 2 === 0 ? 40 : 14 + (p[2] ?? 0.5) * 22;
			pts.push(`${50 + Math.cos(a) * r},${50 + Math.sin(a) * r}`);
		}
		return 'M' + pts.join('L') + 'Z';
	}
</script>

{#if shown}
	<button class="fragment-reveal" onclick={dismiss} aria-label="Dismiss fragment">
		<svg viewBox="0 0 100 100" class="glyph" aria-hidden="true">
			<path d={glyphPath(shown.glyphParams)} />
			<circle cx="50" cy="50" r={6 + (shown.glyphParams[3] ?? 0.5) * 8} />
		</svg>
		<div class="text">
			<div class="kicker">FRAGMENT {gameState.fragmentCount}/{TOTAL_FRAGMENTS} RECOVERED</div>
			<div class="title">{shown.title}</div>
			<div class="lore">{shown.loreText}</div>
			<div class="foot">Kept in your collection at /secrets</div>
		</div>
	</button>
{/if}

<style>
	.fragment-reveal {
		position: fixed;
		left: 50%;
		top: 18%;
		transform: translateX(-50%);
		z-index: 40;
		display: flex;
		gap: 16px;
		align-items: center;
		max-width: min(560px, 92vw);
		padding: 16px 20px;
		background: rgba(6, 10, 24, 0.88);
		border: 1px solid rgba(255, 200, 90, 0.5);
		border-radius: 6px;
		box-shadow: 0 0 40px rgba(255, 190, 70, 0.25);
		color: #f3e6c8;
		font-family: monospace;
		text-align: left;
		cursor: pointer;
		animation: fr-in 0.6s ease-out;
	}
	.glyph {
		flex: 0 0 72px;
		width: 72px;
		height: 72px;
		fill: none;
		stroke: #ffc95a;
		stroke-width: 1.5;
		filter: drop-shadow(0 0 6px #ffb340);
		animation: fr-spin 12s linear infinite;
	}
	.kicker { font-size: 10px; letter-spacing: 0.18em; color: #ffc95a; }
	.title { font-size: 17px; margin: 4px 0 6px; color: #fff4d8; }
	.lore { font-size: 12px; line-height: 1.5; opacity: 0.85; }
	.foot { font-size: 10px; margin-top: 8px; opacity: 0.55; }
	@keyframes fr-in {
		from { opacity: 0; transform: translate(-50%, -12px) scale(0.96); }
		to { opacity: 1; transform: translate(-50%, 0) scale(1); }
	}
	@keyframes fr-spin { to { transform: rotate(360deg); } }
	@media (prefers-reduced-motion: reduce) {
		.fragment-reveal, .glyph { animation: none; }
	}
</style>
