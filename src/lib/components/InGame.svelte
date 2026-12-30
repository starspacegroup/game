<script lang="ts">
	import { onMount } from 'svelte';
	import { authState } from '$lib/stores/authState.svelte';
	import { gameState } from '$lib/stores/gameState.svelte';
	import GameScene from '$lib/components/game/GameScene.svelte';
	import FragmentReveal from '$lib/components/ui/FragmentReveal.svelte';
	import HUD from '$lib/components/ui/HUD.svelte';
	import VirtualJoystick from '$lib/components/ui/VirtualJoystick.svelte';
	import ChatBox from '$lib/components/ui/ChatBox.svelte';
	import PlayerIndicators from '$lib/components/ui/PlayerIndicators.svelte';
	import SphereMap from '$lib/components/ui/SphereMap.svelte';
	import PowerUpNotification from '$lib/components/ui/PowerUpNotification.svelte';
	import DeathScreen from '$lib/components/ui/DeathScreen.svelte';
	import SolveReveal from '$lib/components/ui/SolveReveal.svelte';

	// Discord roles for playing. The game does not wait for it or need it.
	onMount(() => {
		if (authState.isLoggedIn) fetch('/api/game/played', { method: 'POST' }).catch(() => {});
	});
</script>

<GameScene />

<HUD />
<SphereMap />
<PlayerIndicators />
<PowerUpNotification />
{#if gameState.isMobile}
	<VirtualJoystick />
{/if}
<ChatBox />
<FragmentReveal />
{#if gameState.solveSequenceActive}
	<SolveReveal
		fragment={gameState.lastUnlockedFragment}
		onComplete={() => {
			gameState.solveSequenceActive = false;
		}}
	/>
{/if}

<!-- Multiplayer death screen (shown over game while still connected) -->
<DeathScreen />
