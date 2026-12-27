<script lang="ts">
	import { onMount } from 'svelte';
	import { gameState } from '$lib/stores/gameState.svelte';
	import { authState } from '$lib/stores/authState.svelte';
	import { setupKeyboardControls, setupMouseControls } from '$lib/stores/inputState.svelte';
	import WelcomeScreen from '$lib/components/ui/WelcomeScreen.svelte';
	import { loadGameView, loadSession } from '$lib/game/lazy';
	import type { Component } from 'svelte';

	// The game view (Three.js, HUD) is fetched when a run starts, not with the menu.
	let InGame = $state<Component | null>(null);
	const inRun = $derived(gameState.phase === 'playing');
	$effect(() => {
		if (inRun && !InGame) {
			loadGameView().then((m) => (InGame = m.default));
		}
	});

	let gameContainer: HTMLDivElement | undefined = $state();
	let cleanupKeyboard: (() => void) | undefined;
	let cleanupMouse: (() => void) | undefined;

	/**
	 * Handle session end (browser close / navigate away) while the player is alive.
	 * Saves personal best to localStorage synchronously and uses sendBeacon to
	 * submit the score to the leaderboard (works reliably during page unload).
	 */
	/** Highest score already sent, so repeated triggers don't resubmit the same run. */
	let lastSubmittedScore = 0;

	function handleSessionEnd(): void {
		// Only act if player is in an active game and not already dead
		if (gameState.phase !== 'playing' || gameState.multiplayerDead) return;

		const score = gameState.score;
		const wave = gameState.wave;

		// Fires from several events now (see onMount) — only the first one with
		// a given score does any work. Score only grows during a run, so a
		// player who backgrounds the app, returns and scores more still submits
		// the improvement on the next trigger.
		if (score <= lastSubmittedScore) return;
		lastSubmittedScore = score;

		// Save personal best to localStorage (synchronous, always works)
		if (score > 0) {
			const currentBest = parseInt(localStorage.getItem('starspace_personal_best') || '0', 10) || 0;
			if (score > currentBest) {
				localStorage.setItem('starspace_personal_best', String(score));
			}
		}

		// Submit score to leaderboard via sendBeacon (fire-and-forget, survives page unload)
		if (score > 0) {
			const payload: Record<string, unknown> = { score, wave };
			if (!authState.isLoggedIn) {
				// Persist a freshly minted ID, or this run lands under an identity
				// no later run can improve on. GameWorld normally creates it first;
				// this covers the case where it never mounted.
				let guestId = localStorage.getItem('starspace_guest_id');
				if (!guestId) {
					guestId = crypto.randomUUID();
					localStorage.setItem('starspace_guest_id', guestId);
				}
				payload.guestId = guestId;
				payload.guestName = 'Guest';
			}

			const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
			navigator.sendBeacon('/api/leaderboard', blob);
		}
	}

	function onBeforeUnload(): void {
		handleSessionEnd();
	}

	function onPageHide(): void {
		handleSessionEnd();
	}

	function onVisibilityChange(): void {
		if (document.visibilityState === 'hidden') handleSessionEnd();
	}

	onMount(() => {
		// `beforeunload` alone loses mobile scores: it is unreliable on mobile
		// browsers, and backgrounding the app — the normal way a phone session
		// ends — often never fires it. `pagehide` and visibilitychange→hidden do
		// fire there. handleSessionEnd() is idempotent per score, so overlapping
		// events on desktop cost nothing.
		window.addEventListener('beforeunload', onBeforeUnload);
		window.addEventListener('pagehide', onPageHide);
		document.addEventListener('visibilitychange', onVisibilityChange);
		// Detect mobile
		gameState.isMobile =
			'ontouchstart' in window ||
			navigator.maxTouchPoints > 0 ||
			window.innerWidth < 768;

		// Setup controls
		cleanupKeyboard = setupKeyboardControls();
		if (gameContainer && !gameState.isMobile) {
			cleanupMouse = setupMouseControls(gameContainer);
		}

		// Request fullscreen on mobile after first interaction
		if (gameState.isMobile) {
			const requestFs = () => {
				if (!document.fullscreenElement) {
					document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
				}
				document.removeEventListener('touchstart', requestFs);
			};
			document.addEventListener('touchstart', requestFs, { once: true });

			// Also try to scroll away the address bar as a fallback
			window.scrollTo(0, 1);
		}

		// Handle resize
		function onResize(): void {
			gameState.isMobile = window.innerWidth < 768;
		}
		window.addEventListener('resize', onResize);

		// Fetch the game in the background once the menu is up, so that starting
		// a run does not wait on the network. Skipped when the browser asks to
		// save data.
		let idle: ReturnType<typeof setTimeout> | undefined;
		const preload = () => {
			const conn = (navigator as { connection?: { saveData?: boolean } }).connection;
			if (conn?.saveData) return;
			idle = setTimeout(() => {
				loadSession();
				loadGameView();
			}, 2500);
		};
		if (document.readyState === 'complete') preload();
		else window.addEventListener('load', preload, { once: true });

		return () => {
			clearTimeout(idle);
			window.removeEventListener('load', preload);
			window.removeEventListener('resize', onResize);
			window.removeEventListener('beforeunload', onBeforeUnload);
			window.removeEventListener('pagehide', onPageHide);
			document.removeEventListener('visibilitychange', onVisibilityChange);
			handleSessionEnd();
			cleanupKeyboard?.();
			cleanupMouse?.();
			loadSession().then((session) => session.disconnect());
		};
	});
</script>

<div id="game-root" bind:this={gameContainer}>
	{#if inRun}
		{#if InGame}
			<InGame />
		{:else}
			<p class="loading" role="status">Loading…</p>
		{/if}
	{/if}

	<!-- Welcome / Game Over screen -->
	<WelcomeScreen />
</div>

<style>
	/* A still star field behind the menu, in place of the 3D scene. */
	#game-root {
		background-image:
			radial-gradient(1px 1px at 20% 30%, #fff 50%, transparent 51%),
			radial-gradient(1px 1px at 70% 15%, #9bf 50%, transparent 51%),
			radial-gradient(1.5px 1.5px at 45% 65%, #fff 50%, transparent 51%),
			radial-gradient(1px 1px at 85% 75%, #fc9 50%, transparent 51%),
			radial-gradient(1px 1px at 10% 85%, #9bf 50%, transparent 51%);
		background-size: 190px 230px, 260px 180px, 310px 290px, 230px 340px, 170px 210px;
	}

	.loading {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		color: var(--color-text-dim);
		font-family: var(--hud-font);
	}
</style>
