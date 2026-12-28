<script lang="ts">
	import { gameState } from '$lib/stores/gameState.svelte';
	import { authState, avatarUrlFor } from '$lib/stores/authState.svelte';
	import logoUrl from '$lib/assets/logo.png';
	import { loadSession } from '$lib/game/lazy';
	import { connectLobby, disconnectLobby, lobbyState, removeRoomFromLobby, reconnectLobby, type LobbyRoomInfo } from '$lib/stores/lobbyClient.svelte';
	import { onMount, untrack } from 'svelte';
	import clip from '$lib/clip.json';
	import { page } from '$app/stores';
	import { dev } from '$app/environment';

	interface LeaderboardEntry {
		userId: string;
		username: string;
		score: number;
		wave: number;
		date: string;
	}

	let creatingRoom = $state(false);
	let linkCopied = $state(false);
	let topScores = $state<LeaderboardEntry[]>([]);
	let lobbyJoinError = $state<string | null>(null);
	let lobbyJoinTimeout = $state<ReturnType<typeof setTimeout> | null>(null);




	let deletingRoomId = $state<string | null>(null);

	// Before the browser takes over, the store is empty (and is shared between
	// requests on the server), so the first render reads the page data.
	let mounted = $state(false);
	const viewer = $derived.by(() => {
		if (mounted) {
			return authState.isLoggedIn ? { name: authState.username, avatar: authState.avatarUrl } : null;
		}
		const user = $page.data.user;
		return user ? { name: user.username, avatar: avatarUrlFor(user.id, user.avatar) } : null;
	});

	const openRooms = $derived(lobbyState.rooms.filter((r) => r.playerCount > 0));

	onMount(() => {
		// The page is rendered on the server with the current session, so that is
		// the truth: copy it into the store, or drop a stale stored sign-in.
		const serverUser = $page.data.user;
		if (serverUser) {
			authState.setUser({
				id: serverUser.id,
				username: serverUser.username,
				avatar: serverUser.avatar
			});
			authState.setSuperAdmin(!!$page.data.isSuperAdmin);
		} else {
			authState.logout();
		}
		mounted = true;

		// Fetch available multiplayer rooms
		connectLobby();

		// Fetch top leaderboard scores for preview
		fetch('/api/leaderboard?limit=5')
			.then(r => r.json() as Promise<{ entries?: LeaderboardEntry[] }>)
			.then((data) => {
				topScores = data.entries ?? [];
			})
			.catch(() => {/* best-effort */});

		// Check for invite link (?join=ROOM_ID)
		const params = new URLSearchParams(window.location.search);
		const joinRoom = params.get('join');
		if (joinRoom && authState.isLoggedIn) {
			// Clean URL
			window.history.replaceState({}, '', '/');
			// Enter lobby for this room
			enterLobby(joinRoom);
		} else if (joinRoom) {
			// Not logged in yet — clean URL but remember the room to join after login
			window.history.replaceState({}, '', '/');
			// Store in sessionStorage so we can pick it up after login
			sessionStorage.setItem('pendingJoinRoom', joinRoom);
		}

		// Check if there's a pending room to join after login
		if (authState.isLoggedIn && !joinRoom) {
			const pendingRoom = sessionStorage.getItem('pendingJoinRoom');
			if (pendingRoom) {
				sessionStorage.removeItem('pendingJoinRoom');
				enterLobby(pendingRoom);
			}
		}
	});

	// Connect/disconnect lobby WebSocket based on screen visibility
	$effect(() => {
		const phase = gameState.phase;
		if (phase === 'welcome' || phase === 'gameover' || phase === 'lobby') {
			connectLobby();
		} else {
			disconnectLobby();
		}
	});

	// Clear lobby join timeout when we successfully get lobby state
	$effect(() => {
		if (gameState.lobbyState && lobbyJoinTimeout) {
			clearTimeout(lobbyJoinTimeout);
			lobbyJoinTimeout = null;
			lobbyJoinError = null;
		}
	});

	async function createMultiplayerRoom(): Promise<void> {
		creatingRoom = true;
		try {
			const response = await fetch('/api/game/rooms', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					name: `${authState.username}'s Game`,
					isPrivate: true
				})
			});
			if (response.status === 401) {
				// The sign-in is no longer valid: show the login button again.
				authState.logout();
				return;
			}
			const data = await response.json() as { success?: boolean; room?: LobbyRoomInfo };
			if (data.success && data.room) {
				// Enter lobby phase — connect via WebSocket but don't start game yet
				enterLobby(data.room.id);
			}
		} catch {
			console.error('Failed to create room');
		} finally {
			creatingRoom = false;
		}
	}

	async function enterLobby(roomId: string): Promise<void> {
		if (!roomId) {
			lobbyJoinError = 'Invalid room link.';
			return;
		}

		lobbyJoinError = null;

		const session = await loadSession();

		// Disconnect any existing connection
		session.disconnect();
		session.resetRun();

		// Set phase to lobby
		gameState.phase = 'lobby';
		gameState.mode = 'multiplayer';

		// Connect to the room's WebSocket (join message will be sent automatically)
		session.connectToServer(roomId);

		// Clear any existing timeout
		if (lobbyJoinTimeout) clearTimeout(lobbyJoinTimeout);

		// Set a timeout — if we don't get lobby-state or welcome within 8 seconds,
		// something is wrong (room gone, server down, etc.)
		lobbyJoinTimeout = setTimeout(() => {
			if (gameState.phase === 'lobby' && !gameState.lobbyState) {
				// Never received lobby state — room is likely gone
				session.disconnect();
				gameState.phase = 'welcome';
				gameState.mode = 'solo';
				lobbyJoinError = 'Could not connect to room. It may have ended or been deleted.';
			}
			lobbyJoinTimeout = null;
		}, 8000);
	}

	function getInviteLink(): string {
		const roomCode = gameState.lobbyState?.roomCode || '';
		if (!roomCode) return '';
		return `${window.location.origin}?join=${encodeURIComponent(roomCode)}`;
	}

	async function copyInviteLink(): Promise<void> {
		const link = getInviteLink();
		if (!link) return;
		try {
			await navigator.clipboard.writeText(link);
			linkCopied = true;
			setTimeout(() => { linkCopied = false; }, 2000);
		} catch {
			// Fallback: select text from a temporary input
			const input = document.createElement('input');
			input.value = link;
			document.body.appendChild(input);
			input.select();
			document.execCommand('copy');
			document.body.removeChild(input);
			linkCopied = true;
			setTimeout(() => { linkCopied = false; }, 2000);
		}
	}

	function togglePrivacy(): void {
		if (!gameState.lobbyState) return;
		const isPrivate = !gameState.lobbyState.isPrivate;
		loadSession().then((session) => session.sendSetPrivacy(isPrivate));
	}

	function handleStartGame(): void {
		requestFullscreen();
		loadSession().then((session) => session.sendStartGame());
	}

	function leaveLobby(): void {
		if (lobbyJoinTimeout) {
			clearTimeout(lobbyJoinTimeout);
			lobbyJoinTimeout = null;
		}
		lobbyJoinError = null;
		loadSession().then((session) => session.disconnect());
		gameState.lobbyState = null;
		gameState.phase = 'welcome';
		gameState.mode = 'solo';
	}

	const isHost = $derived(
		gameState.lobbyState?.hostId === authState.userId
	);

	function loginWithDiscord(): void {
		window.location.href = '/api/auth/discord';
	}

	// --- Dev-only virtual login (compiled out of production builds) ---
	let devUsername = $state('Dev Player');
	let devAsAdmin = $state(false);
	let devLoginError = $state<string | null>(null);

	async function devLogin(): Promise<void> {
		devLoginError = null;
		try {
			const res = await fetch('/api/auth/dev-login', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ username: devUsername, superAdmin: devAsAdmin })
			});
			if (!res.ok) {
				devLoginError = `Dev login unavailable (${res.status})`;
				return;
			}
			const data = await res.json() as {
				user: { id: string; username: string; avatar: string | null };
				superAdmin: boolean;
			};
			authState.setUser(data.user);
			authState.setSuperAdmin(data.superAdmin);
		} catch {
			devLoginError = 'Dev login request failed';
		}
	}

	async function logout(): Promise<void> {
		authState.logout();
		try {
			await fetch('/api/auth/logout', { method: 'POST' });
		} catch {
			// Cookie clear is best-effort
		}
	}

	// --- The game's sound, without starting a game ---
	let music = $state<'off' | 'loading' | 'on'>('off');

	// --- The clip: a still first, the recording once the page itself is up ---
	let clipSrc = $state(clip.still);
	let clipFrame: HTMLElement | undefined = $state();
	let clipFile: Blob | undefined;
	let clipStart = 0;

	async function playClip(): Promise<void> {
		if (!clipFile) return;
		// A new address starts the recording from its first frame. It is made
		// ready first, so the frame is never empty.
		const next = new Image();
		next.src = URL.createObjectURL(clipFile);
		await next.decode().catch(() => {});
		const old = clipSrc;
		clipSrc = next.src;
		if (old.startsWith('blob:')) URL.revokeObjectURL(old);
	}

	onMount(() => {
		const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
		const saveData = (navigator as { connection?: { saveData?: boolean } }).connection?.saveData;
		if (calm || saveData) return;
		const fetchClip = async () => {
			// The large file only where the frame has pixels for it. Phones keep the
			// small one, which saves their data.
			const width = clipFrame?.clientWidth ?? 0;
			const wide = width > 500 && width * devicePixelRatio > 960;
			const response = await fetch(wide ? clip.clip : clip.small).catch(() => null);
			if (!response?.ok) return; // the still stays
			clipFile = await response.blob();
			playClip();
		};
		if (document.readyState === 'complete') fetchClip();
		else window.addEventListener('load', fetchClip, { once: true });
		return () => window.removeEventListener('load', fetchClip);
	});

	async function toggleMusic(): Promise<void> {
		if (music === 'loading') return;
		const turnOn = music === 'off';
		if (turnOn) music = 'loading';
		const preview = await import('$lib/audio/preview');
		if (!turnOn) {
			preview.stopPreview();
			music = 'off';
			return;
		}
		gameState.muted = false;
		await preview.startPreview(() => clipStart);
		if (music !== 'loading') return;
		// From the top, so that picture and sound begin together.
		music = 'on';
		await playClip();
	}

	// A game takes the music over; anywhere else it stops with this screen.
	$effect(() => {
		const phase = gameState.phase;
		if (phase === 'welcome' || phase === 'gameover' || untrack(() => music) === 'off') return;
		music = 'off';
		import('$lib/audio/preview').then((preview) => preview.stopPreview(phase === 'playing'));
	});

	function requestFullscreen(): void {
		if (gameState.isMobile && !document.fullscreenElement) {
			document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
		}
	}

	async function startGame(mode: 'solo' | 'multiplayer' = 'solo', roomId?: string): Promise<void> {
		// Fullscreen needs the click itself, so ask before anything is awaited.
		requestFullscreen();
		const session = await loadSession();
		// Disconnect any existing multiplayer connection before resetting
		session.disconnect();
		session.resetRun();

		// Only generate world locally for solo mode
		// For multiplayer, server will send full world state
		if (mode === 'solo') session.prepareSoloWorld();
		gameState.phase = 'playing';

		// Connect to multiplayer if requested
		if (mode === 'multiplayer') {
			session.connectToServer(roomId || 'default');
		}
	}

	async function deleteRoom(roomId: string, event?: MouseEvent): Promise<void> {
		event?.stopPropagation();
		event?.preventDefault();

		if (!confirm('Delete this room? All players will be disconnected.')) return;

		deletingRoomId = roomId;
		try {
			const response = await fetch('/api/game/rooms', {
				method: 'DELETE',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					roomId,
					userId: authState.userId
				})
			});
			if (!response.ok) {
				const data = await response.json() as { error?: string };
				console.error('Delete room failed:', response.status, data.error);
				alert(`Failed to delete room: ${data.error || response.statusText}`);
				return;
			}
			// Success — force-remove from lobby state immediately so UI updates
			// even if the lobby WebSocket notification is delayed
			removeRoomFromLobby(roomId);
			// Force-reconnect lobby to verify server-side deletion propagated
			reconnectLobby();
		} catch (err) {
			console.error('Failed to delete room:', err);
			alert('Failed to delete room — network error');
		} finally {
			deletingRoomId = null;
		}
	}

	function joinRoom(roomId: string): void {
		enterLobby(roomId);
	}


</script>

{#if gameState.phase === 'lobby' && gameState.lobbyState}
	<!-- ===== WAITING ROOM / LOBBY ===== -->
	<div class="welcome-overlay" role="dialog" aria-label="Waiting room">
		<div class="welcome-content">
			<div class="org-line">
				<img src={logoUrl} alt="*Space logo" class="org-logo" />
				<span class="org-name">*SPACE</span>
			</div>
			<h1 class="title">
				<span class="title-game">LOBBY</span>
			</h1>

			<div class="lobby-section">
				<!-- Privacy toggle (host only) -->
				{#if isHost}
					<div class="privacy-toggle">
						<button
							class="privacy-btn"
							class:private={gameState.lobbyState.isPrivate}
							class:public={!gameState.lobbyState.isPrivate}
							onclick={togglePrivacy}
						>
							<span class="privacy-icon">{gameState.lobbyState.isPrivate ? '🔒' : '🌐'}</span>
							<span class="privacy-label">{gameState.lobbyState.isPrivate ? 'PRIVATE' : 'PUBLIC'}</span>
						</button>
						<span class="privacy-hint">
							{gameState.lobbyState.isPrivate ? 'Only people with the link can join' : 'Visible to everyone on the home page'}
						</span>
					</div>
				{:else}
					<div class="privacy-badge" class:private={gameState.lobbyState.isPrivate}>
						<span class="privacy-icon">{gameState.lobbyState.isPrivate ? '🔒' : '🌐'}</span>
						<span>{gameState.lobbyState.isPrivate ? 'Private Room' : 'Public Room'}</span>
					</div>
				{/if}

				<!-- Invite link -->
				{#if getInviteLink()}
					<div class="invite-section">
						<label class="invite-label" for="invite-link-input">INVITE LINK</label>
						<div class="invite-row">
							<input
								id="invite-link-input"
								type="text"
								class="invite-input"
								value={getInviteLink()}
								readonly
								onclick={(e) => (e.target as HTMLInputElement).select()}
							/>
							<button class="copy-btn" onclick={copyInviteLink}>
								{linkCopied ? '✓ COPIED' : 'COPY'}
							</button>
						</div>
					</div>
				{:else}
					<div class="invite-section">
						<span class="invite-label">INVITE LINK</span>
						<div class="invite-row">
							<span class="invite-input invite-loading">Generating link...</span>
						</div>
					</div>
				{/if}

				<!-- Player list -->
				<div class="lobby-players">
					<h3 class="lobby-players-header">
						PLAYERS ({gameState.lobbyState.players.length})
					</h3>
					<div class="lobby-players-list">
						{#each gameState.lobbyState.players as player (player.id)}
							<div class="lobby-player-row">
								{#if player.avatarUrl}
									<img src={player.avatarUrl} alt="" class="lobby-player-avatar" />
								{:else}
									<div class="lobby-player-avatar-placeholder">?</div>
								{/if}
								<span class="lobby-player-name">{player.username}</span>
								{#if player.id === gameState.lobbyState.hostId}
									<span class="host-badge">HOST</span>
								{/if}
							</div>
						{/each}
					</div>
					{#if gameState.lobbyState.players.length < 2}
						<div class="waiting-hint">Waiting for more players to join...</div>
					{/if}
				</div>

				<!-- Action buttons -->
				<div class="lobby-actions">
					{#if isHost}
						<button
							class="start-btn multiplayer-btn lobby-start-btn"
							onclick={handleStartGame}
							disabled={gameState.lobbyState.players.length < 1}
						>
							START GAME ({gameState.lobbyState.players.length} player{gameState.lobbyState.players.length !== 1 ? 's' : ''})
						</button>
					{:else}
						<div class="waiting-for-host">
							<div class="waiting-dots">
								<span class="dot"></span><span class="dot"></span><span class="dot"></span>
							</div>
							<span>Waiting for host to start the game...</span>
						</div>
					{/if}
					<button class="leave-btn" onclick={leaveLobby}>
						LEAVE ROOM
					</button>
				</div>
			</div>
		</div>
	</div>
{:else if gameState.phase === 'welcome' || gameState.phase === 'gameover'}
	<div class="welcome-overlay home" role="dialog" aria-label="Welcome screen">
		{#if viewer}
			<div class="user-info">
				{#if viewer.avatar}
					<img src={viewer.avatar} alt="" class="avatar" />
				{/if}
				<span class="username">{viewer.name}</span>
				<button class="logout-btn" onclick={logout}>Log out</button>
			</div>
		{/if}

		<div class="clip" bind:this={clipFrame}>
			<img
				src={clipSrc}
				onload={() => (clipStart = performance.now())}
				width="1280"
				height="800"
				fetchpriority="high"
				alt="Recorded play, solo and multiplayer in turn, from wave 1 to wave 6 and the success screen."
			/>
			<button class="sound-btn" aria-pressed={music === 'on'} disabled={!mounted} onclick={toggleMusic}>
				<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
					<path d="M11 5 6 9H3v6h3l5 4z" fill="currentColor" />
					{#if music === 'on'}
						<path d="M15 9a4 4 0 0 1 0 6M18 6a8 8 0 0 1 0 12" />
					{:else}
						<path d="m16 9.5 5 5m0-5-5 5" />
					{/if}
				</svg>
				{music === 'on' ? 'Sound on' : music === 'loading' ? 'Loading' : 'Sound off'}
			</button>
		</div>

		<div class="home-content">
			<div class="org-line">
				<img src={logoUrl} alt="*Space logo" class="org-logo" />
				<span class="org-name">*SPACE</span>
			</div>
			<h1 class="title"><span class="title-game">GAME</span></h1>
			<p class="lede">
				Fly a ship across a sphere with no edges. Convert hostile ships into allied satellites, collect
				power&#8209;ups, survive.
			</p>

			{#if lobbyJoinError}
				<div class="lobby-error" role="alert">{lobbyJoinError}</div>
			{/if}

			<div class="actions">
				<button class="start-btn solo-btn" disabled={!mounted} onclick={() => startGame('solo')}>PLAY SOLO</button>
				{#if viewer}
					<button class="start-btn multiplayer-btn" onclick={createMultiplayerRoom} disabled={!mounted || creatingRoom}>
						{creatingRoom ? 'CREATING...' : 'CREATE MULTIPLAYER ROOM'}
					</button>
				{:else}
					<button class="discord-btn" onclick={loginWithDiscord}>
						<svg class="discord-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
							<path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/>
						</svg>
						Log in with Discord
					</button>
					<p class="login-prompt">Log in to play with others and to keep what you find.</p>
				{/if}
			</div>

			{#if viewer && openRooms.length > 0}
				<section class="panel">
					<h2 class="panel-title"><span class="live-dot" class:connected={lobbyState.connected}></span> ACTIVE GAMES</h2>
					<div class="rooms-list">
					{#each openRooms as room (room.id)}
						<div class="room-row">
							<button class="room-btn" onclick={() => joinRoom(room.id)}>
								<span class="room-name">{room.name}</span>
								<span class="room-info">
									<span class="room-players">{room.playerCount} player{room.playerCount !== 1 ? 's' : ''}</span>
									{#if room.wave && room.wave > 1}
										<span class="room-wave">Wave {room.wave}</span>
									{/if}
								</span>
							</button>
							{#if authState.isSuperAdmin || room.createdBy === authState.username}
								<button
									class="room-delete-btn"
									onclick={(e) => deleteRoom(room.id, e)}
									disabled={deletingRoomId === room.id}
									title="Delete room"
								>
									{deletingRoomId === room.id ? '...' : 'X'}
								</button>
							{/if}
						</div>
					{/each}
					</div>
				</section>
			{/if}

			{#if !viewer}
				{#if dev}
					<div class="dev-login">
						<h3 class="dev-login-header">DEV LOGIN — not available in production</h3>
						<div class="dev-login-row">
							<input
								class="dev-login-input"
								type="text"
								bind:value={devUsername}
								maxlength="32"
								placeholder="Username"
								aria-label="Dev login username"
								onkeydown={(e) => { if (e.key === 'Enter') devLogin(); }}
							/>
							<button class="dev-login-btn" onclick={devLogin}>Log in</button>
						</div>
						<label class="dev-login-check">
							<input type="checkbox" bind:checked={devAsAdmin} />
							<span>super admin (unlocks /superadmin)</span>
						</label>
						{#if devLoginError}
							<p class="dev-login-error">{devLoginError}</p>
						{/if}
					</div>
				{/if}
			{/if}

			{#if topScores.length > 0}
				<section class="panel">
					<h2 class="panel-title">
						TOP SOLO SCORES
						<a href="/leaderboard" class="leaderboard-view-all">VIEW ALL</a>
					</h2>
					<div class="leaderboard-preview-list">
						{#each topScores as entry, i (entry.userId + '-' + i)}
							{@const rank = i + 1}
							<div class="lb-row" class:lb-gold={rank === 1} class:lb-silver={rank === 2} class:lb-bronze={rank === 3}>
								<span class="lb-rank">#{rank}</span>
								<span class="lb-name">{entry.username}</span>
								<span class="lb-score">{entry.score.toLocaleString()}</span>
								<span class="lb-wave">W{entry.wave}</span>
							</div>
						{/each}
					</div>
				</section>
			{/if}

			<a href="https://starspace.group" target="_blank" rel="noopener noreferrer" class="footer-link">starspace.group</a>
		</div>
	</div>
{/if}

<style>
	/* ===== MOBILE-FIRST WELCOME SCREEN STYLES ===== */
	.welcome-overlay {
		position: fixed;
		inset: 0;
		background: radial-gradient(ellipse at center, rgba(0, 10, 30, 0.55) 0%, rgba(0, 0, 10, 0.85) 100%);
		display: flex;
		align-items: flex-start;
		justify-content: center;
		z-index: 100;
		/* Mobile-first padding with safe areas */
		padding: calc(var(--safe-top, 0px) + 16px) calc(var(--safe-right, 0px) + 16px) calc(var(--safe-bottom, 0px) + 16px) calc(var(--safe-left, 0px) + 16px);
		overflow-y: auto;
		-webkit-overflow-scrolling: touch;
		touch-action: pan-y;
	}

	.welcome-content {
		text-align: center;
		max-width: 100%;
		width: 100%;
		/* Ensure content doesn't touch edges on small screens */
		padding: 0 var(--spacing-md, 12px);
		/* Center vertically when content is shorter than viewport */
		margin: auto 0;
	}

	/* Mobile-first title sizing */
	.title {
		font-size: var(--font-3xl, 2.25rem);
		font-weight: 900;
		/* line-height: 1 packs the line box tighter than the font's own metrics
		   (~1.36em at weight 900), so the glyph box overflows ~0.18em above it
		   and collided with .org-line — worst at the 6.5rem desktop size, where
		   it ate the 4px gap and ran into the *SPACE lockup. The em margin
		   compensates proportionally, so it holds at every breakpoint. */
		margin: 0.2em 0 var(--spacing-lg, 16px) 0;
		letter-spacing: 3px;
		line-height: 1;
	}

	.title-game {
		background: linear-gradient(135deg, #00ff88, #4488ff);
		-webkit-background-clip: text;
		-webkit-text-fill-color: transparent;
		background-clip: text;
		text-shadow: none;
		filter: drop-shadow(0 0 20px rgba(0, 255, 136, 0.4));
	}

	.org-line {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		margin-bottom: 4px;
	}

	.org-logo {
		width: 24px;
		height: 24px;
		object-fit: contain;
		/* The mark is a full-bleed square with its own dark field, so without a
		   radius it reads as a hard-edged box on the page background. Matches
		   the leaderboard header's treatment of the same asset. */
		border-radius: 5px;
		filter: drop-shadow(0 0 6px rgba(68, 136, 255, 0.4));
	}

	.org-name {
		font-family: var(--hud-font, monospace);
		font-size: var(--font-sm, 0.875rem);
		color: #8899bb;
		letter-spacing: 3px;
	}

	/* Discord button - touch-friendly */

	/* Dev-only virtual login — deliberately looks like scaffolding, not UI */
	.dev-login {
		width: 100%;
		max-width: 320px;
		margin: 0 auto var(--spacing-lg, 16px);
		padding: var(--spacing-md, 12px);
		border: 1px dashed rgba(255, 176, 0, 0.5);
		border-radius: 8px;
		background: rgba(255, 176, 0, 0.05);
		text-align: left;
	}

	.dev-login-header {
		margin: 0 0 var(--spacing-sm, 8px);
		font-family: var(--hud-font, monospace);
		font-size: 0.6875rem;
		font-weight: 600;
		letter-spacing: 1px;
		color: #ffb000;
	}

	.dev-login-row {
		display: flex;
		gap: var(--spacing-sm, 8px);
	}

	.dev-login-input {
		flex: 1;
		min-width: 0;
		min-height: var(--touch-target, 44px);
		padding: 0 10px;
		font-family: var(--hud-font, monospace);
		font-size: var(--font-sm, 0.875rem);
		color: #e8eef8;
		background: rgba(0, 0, 0, 0.4);
		border: 1px solid rgba(255, 176, 0, 0.35);
		border-radius: 6px;
	}

	.dev-login-input:focus {
		outline: none;
		border-color: #ffb000;
	}

	.dev-login-btn {
		min-height: var(--touch-target, 44px);
		padding: 0 var(--spacing-md, 12px);
		font-family: var(--hud-font, monospace);
		font-size: var(--font-sm, 0.875rem);
		letter-spacing: 1px;
		color: #1a1200;
		background: #ffb000;
		border: none;
		border-radius: 6px;
		cursor: pointer;
		-webkit-tap-highlight-color: transparent;
	}

	.dev-login-btn:hover,
	.dev-login-btn:active {
		background: #ffc740;
	}

	.dev-login-check {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-top: var(--spacing-sm, 8px);
		font-family: var(--hud-font, monospace);
		font-size: 0.75rem;
		color: #ccb488;
		cursor: pointer;
	}

	.dev-login-check input {
		accent-color: #ffb000;
		width: 16px;
		height: 16px;
	}

	.dev-login-error {
		margin: var(--spacing-sm, 8px) 0 0;
		font-family: var(--hud-font, monospace);
		font-size: 0.75rem;
		color: #ff6b6b;
	}

	/* Start button - touch-friendly */
	.start-btn {
		display: inline-block;
		min-height: var(--touch-target-comfortable, 48px);
		padding: var(--spacing-md, 12px) var(--spacing-xl, 24px);
		font-family: var(--hud-font, monospace);
		font-size: var(--font-md, 1rem);
		letter-spacing: 2px;
		color: #000;
		background: linear-gradient(135deg, #00ff88, #44ffaa);
		border: none;
		border-radius: 8px;
		cursor: pointer;
		transition: all 0.2s;
		box-shadow: 0 0 25px rgba(0, 255, 136, 0.3);
		margin-bottom: var(--spacing-sm, 8px);
		-webkit-tap-highlight-color: transparent;
		width: 100%;
		max-width: 320px;
		font-weight: 700;
	}

	.start-btn:hover,
	.start-btn:active {
		transform: scale(1.02);
		box-shadow: 0 0 40px rgba(0, 255, 136, 0.5);
	}

	.start-btn:disabled {
		opacity: 0.6;
		cursor: not-allowed;
		transform: none;
	}

	/* Game modes container */

	.multiplayer-btn {
		background: linear-gradient(135deg, #4488ff, #66aaff);
		box-shadow: 0 0 25px rgba(68, 136, 255, 0.3);
	}

	.multiplayer-btn:hover,
	.multiplayer-btn:active {
		box-shadow: 0 0 40px rgba(68, 136, 255, 0.5);
	}

	/* Rooms section */

	.rooms-list {
		display: flex;
		flex-direction: column;
		gap: var(--spacing-xs, 4px);
	}

	.room-row {
		display: flex;
		gap: var(--spacing-xs, 4px);
		align-items: stretch;
	}

	.room-row .room-btn {
		flex: 1;
	}

	.room-delete-btn {
		min-width: var(--touch-target-min, 44px);
		min-height: var(--touch-target-min, 44px);
		padding: var(--spacing-sm, 8px);
		font-family: var(--hud-font, monospace);
		font-size: var(--font-sm, 0.875rem);
		font-weight: bold;
		color: #ff6666;
		background: rgba(255, 68, 68, 0.1);
		border: 1px solid rgba(255, 68, 68, 0.3);
		border-radius: 6px;
		cursor: pointer;
		transition: all 0.2s;
		-webkit-tap-highlight-color: transparent;
	}

	.room-delete-btn:hover:not(:disabled) {
		background: rgba(255, 68, 68, 0.25);
		border-color: rgba(255, 68, 68, 0.6);
	}

	.room-delete-btn:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.room-btn {
		display: flex;
		justify-content: space-between;
		align-items: center;
		min-height: var(--touch-target-comfortable, 48px);
		padding: var(--spacing-sm, 8px) var(--spacing-md, 12px);
		font-family: var(--hud-font, monospace);
		font-size: var(--font-sm, 0.875rem);
		background: rgba(68, 136, 255, 0.1);
		border: 1px solid rgba(68, 136, 255, 0.3);
		border-radius: 6px;
		cursor: pointer;
		transition: all 0.2s;
		-webkit-tap-highlight-color: transparent;
		text-align: left;
	}

	.room-btn:hover,
	.room-btn:active {
		background: rgba(68, 136, 255, 0.2);
		border-color: rgba(68, 136, 255, 0.6);
		transform: scale(1.01);
	}

	.room-name {
		color: #00ff88;
		flex: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.room-info {
		display: flex;
		gap: var(--spacing-sm, 8px);
		color: #8899aa;
		font-size: var(--font-xs, 0.75rem);
	}

	.room-players {
		color: #4488ff;
	}

	.room-wave {
		color: #ff8844;
	}

	.live-dot {
		display: inline-block;
		width: 6px;
		height: 6px;
		background: #666;
		border-radius: 50%;
		margin-right: 4px;
		vertical-align: middle;
		transition: background 0.3s, box-shadow 0.3s;
	}

	.live-dot.connected {
		background: #00ff88;
		box-shadow: 0 0 6px rgba(0, 255, 136, 0.6);
		animation: pulse-dot 2s ease-in-out infinite;
	}

	@keyframes pulse-dot {
		0%, 100% { opacity: 1; }
		50% { opacity: 0.3; }
	}

	.footer-link {
		font-family: var(--hud-font, monospace);
		font-size: var(--font-xs, 0.75rem);
		color: #556677;
		letter-spacing: 2px;
		text-decoration: none;
		transition: color 0.2s;
	}

	.footer-link:hover {
		color: #8899aa;
	}

	/* ===== LARGER PHONES (375px+) ===== */
	@media (min-width: 375px) {
		.title {
			font-size: 2.5rem;
			letter-spacing: 3px;
		}

		.org-name {
			letter-spacing: 4px;
		}

		.start-btn {
			max-width: 340px;
		}
	}

	/* ===== MEDIUM SCREENS (480px+) ===== */
	@media (min-width: 480px) {
		.welcome-overlay {
			padding: 24px;
		}

		.welcome-content {
			max-width: 480px;
		}

		.title {
			font-size: 3rem;
		}

		.org-name {
			font-size: 0.95rem;
			letter-spacing: 5px;
		}

		.org-logo {
			width: 28px;
			height: 28px;
		}

		.start-btn {
			padding: 14px 40px;
			font-size: 1.1rem;
			letter-spacing: 3px;
			max-width: 360px;
		}

	}

	/* ===== TABLETS AND UP (768px+) ===== */
	@media (min-width: 768px) {
		.welcome-content {
			max-width: 560px;
		}

		.title {
			font-size: 4rem;
			letter-spacing: 5px;
		}

		.org-name {
			font-size: 1rem;
			letter-spacing: 5px;
		}

		.org-logo {
			width: 32px;
			height: 32px;
		}

		.start-btn {
			padding: 16px 48px;
			font-size: 1.15rem;
			margin-bottom: 12px;
			width: auto;
		}

		.room-btn {
			font-size: 0.95rem;
		}

	}

	/* ===== DESKTOP (1024px+) ===== */
	@media (min-width: 1024px) {
		.welcome-content {
			max-width: 720px;
		}

		.title {
			font-size: 5.5rem;
			letter-spacing: 6px;
		}

		.org-name {
			font-size: 1.15rem;
			letter-spacing: 6px;
		}

		.org-logo {
			width: 36px;
			height: 36px;
		}

		.start-btn {
			padding: 18px 56px;
			font-size: 1.25rem;
			letter-spacing: 3px;
		}

		.room-btn {
			font-size: 1.05rem;
		}

	}

	/* ===== LARGE DESKTOP (1280px+) ===== */
	@media (min-width: 1280px) {
		.welcome-content {
			max-width: 860px;
		}

		.title {
			font-size: 6.5rem;
			letter-spacing: 7px;
		}

	}

	/* ===== LOBBY / WAITING ROOM STYLES ===== */
	.lobby-section {
		width: 100%;
		max-width: 400px;
		margin: 0 auto;
		display: flex;
		flex-direction: column;
		gap: var(--spacing-md, 12px);
	}

	.privacy-toggle {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 4px;
	}

	.privacy-btn {
		display: inline-flex;
		align-items: center;
		gap: var(--spacing-sm, 8px);
		min-height: var(--touch-target-min, 44px);
		padding: var(--spacing-sm, 8px) var(--spacing-lg, 16px);
		font-family: var(--hud-font, monospace);
		font-size: var(--font-sm, 0.875rem);
		letter-spacing: 2px;
		border-radius: 6px;
		cursor: pointer;
		transition: all 0.2s;
		-webkit-tap-highlight-color: transparent;
		border: 1px solid;
	}

	.privacy-btn.private {
		background: rgba(255, 170, 0, 0.1);
		border-color: rgba(255, 170, 0, 0.4);
		color: #ffaa00;
	}

	.privacy-btn.private:hover {
		background: rgba(255, 170, 0, 0.2);
		border-color: rgba(255, 170, 0, 0.6);
	}

	.privacy-btn.public {
		background: rgba(0, 255, 136, 0.1);
		border-color: rgba(0, 255, 136, 0.4);
		color: #00ff88;
	}

	.privacy-btn.public:hover {
		background: rgba(0, 255, 136, 0.2);
		border-color: rgba(0, 255, 136, 0.6);
	}

	.privacy-icon {
		font-size: 1.1rem;
	}

	.privacy-label {
		font-weight: 700;
	}

	.privacy-hint {
		font-family: var(--hud-font, monospace);
		font-size: var(--font-xs, 0.75rem);
		color: #667788;
		text-align: center;
	}

	.privacy-badge {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: var(--spacing-sm, 8px);
		font-family: var(--hud-font, monospace);
		font-size: var(--font-sm, 0.875rem);
		padding: var(--spacing-sm, 8px);
		border-radius: 6px;
	}

	.privacy-badge.private {
		color: #ffaa00;
	}

	.invite-section {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.invite-label {
		font-family: var(--hud-font, monospace);
		font-size: var(--font-xs, 0.75rem);
		color: #8899bb;
		letter-spacing: 2px;
		text-align: left;
	}

	.invite-row {
		display: flex;
		gap: var(--spacing-xs, 4px);
	}

	.invite-input {
		flex: 1;
		min-height: var(--touch-target-min, 44px);
		padding: var(--spacing-sm, 8px) var(--spacing-md, 12px);
		font-family: var(--hud-font, monospace);
		font-size: var(--font-xs, 0.75rem);
		background: rgba(255, 255, 255, 0.05);
		border: 1px solid rgba(68, 136, 255, 0.3);
		border-radius: 6px;
		color: #aabbcc;
		outline: none;
		cursor: text;
	}

	.invite-input:focus {
		border-color: rgba(68, 136, 255, 0.6);
	}

	.invite-loading {
		display: flex;
		align-items: center;
		color: #5566aa;
		font-style: italic;
		cursor: default;
	}

	.lobby-error {
		font-family: var(--hud-font, monospace);
		font-size: var(--font-xs, 0.75rem);
		color: #ff5555;
		background: rgba(255, 60, 60, 0.1);
		border: 1px solid rgba(255, 60, 60, 0.3);
		border-radius: 6px;
		padding: var(--spacing-sm, 8px) var(--spacing-md, 12px);
		text-align: center;
		margin-bottom: var(--spacing-sm, 8px);
	}

	.copy-btn {
		min-width: 80px;
		min-height: var(--touch-target-min, 44px);
		padding: var(--spacing-sm, 8px) var(--spacing-md, 12px);
		font-family: var(--hud-font, monospace);
		font-size: var(--font-xs, 0.75rem);
		font-weight: 700;
		letter-spacing: 1px;
		background: rgba(68, 136, 255, 0.15);
		border: 1px solid rgba(68, 136, 255, 0.4);
		border-radius: 6px;
		color: #4488ff;
		cursor: pointer;
		transition: all 0.2s;
		-webkit-tap-highlight-color: transparent;
	}

	.copy-btn:hover {
		background: rgba(68, 136, 255, 0.25);
		border-color: rgba(68, 136, 255, 0.6);
	}

	.lobby-players {
		display: flex;
		flex-direction: column;
		gap: var(--spacing-sm, 8px);
	}

	.lobby-players-header {
		font-family: var(--hud-font, monospace);
		font-size: var(--font-xs, 0.75rem);
		color: #8899bb;
		letter-spacing: 2px;
		margin: 0;
		text-align: center;
	}

	.lobby-players-list {
		display: flex;
		flex-direction: column;
		gap: var(--spacing-xs, 4px);
	}

	.lobby-player-row {
		display: flex;
		align-items: center;
		gap: var(--spacing-sm, 8px);
		padding: var(--spacing-sm, 8px) var(--spacing-md, 12px);
		background: rgba(255, 255, 255, 0.03);
		border: 1px solid rgba(255, 255, 255, 0.08);
		border-radius: 6px;
	}

	.lobby-player-avatar {
		width: 28px;
		height: 28px;
		border-radius: 50%;
		border: 1px solid rgba(68, 136, 255, 0.4);
	}

	.lobby-player-avatar-placeholder {
		width: 28px;
		height: 28px;
		border-radius: 50%;
		background: rgba(68, 136, 255, 0.1);
		border: 1px solid rgba(68, 136, 255, 0.3);
		display: flex;
		align-items: center;
		justify-content: center;
		font-family: var(--hud-font, monospace);
		font-size: var(--font-xs, 0.75rem);
		color: #667788;
	}

	.lobby-player-name {
		flex: 1;
		font-family: var(--hud-font, monospace);
		font-size: var(--font-sm, 0.875rem);
		color: #aabbcc;
	}

	.host-badge {
		font-family: var(--hud-font, monospace);
		font-size: var(--font-xs, 0.75rem);
		font-weight: 700;
		letter-spacing: 1px;
		color: #ffaa00;
		background: rgba(255, 170, 0, 0.1);
		border: 1px solid rgba(255, 170, 0, 0.3);
		padding: 2px 8px;
		border-radius: 4px;
	}

	.waiting-hint {
		font-family: var(--hud-font, monospace);
		font-size: var(--font-xs, 0.75rem);
		color: #667788;
		text-align: center;
		font-style: italic;
	}

	.lobby-actions {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: var(--spacing-sm, 8px);
		margin-top: var(--spacing-sm, 8px);
	}

	.lobby-start-btn {
		width: 100%;
		max-width: 400px;
		font-size: var(--font-md, 1rem) !important;
	}

	.waiting-for-host {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: var(--spacing-sm, 8px);
		font-family: var(--hud-font, monospace);
		font-size: var(--font-sm, 0.875rem);
		color: #8899aa;
		padding: var(--spacing-md, 12px);
	}

	.waiting-dots {
		display: flex;
		gap: 6px;
	}

	.waiting-dots .dot {
		width: 8px;
		height: 8px;
		background: #4488ff;
		border-radius: 50%;
		animation: dot-pulse 1.4s ease-in-out infinite;
	}

	.waiting-dots .dot:nth-child(2) {
		animation-delay: 0.2s;
	}

	.waiting-dots .dot:nth-child(3) {
		animation-delay: 0.4s;
	}

	@keyframes dot-pulse {
		0%, 80%, 100% {
			transform: scale(0.4);
			opacity: 0.3;
		}
		40% {
			transform: scale(1);
			opacity: 1;
		}
	}

	.leave-btn {
		min-height: var(--touch-target-min, 44px);
		padding: var(--spacing-sm, 8px) var(--spacing-lg, 16px);
		font-family: var(--hud-font, monospace);
		font-size: var(--font-xs, 0.75rem);
		letter-spacing: 2px;
		background: transparent;
		border: 1px solid rgba(255, 68, 68, 0.3);
		color: #ff6666;
		border-radius: 6px;
		cursor: pointer;
		transition: all 0.2s;
		-webkit-tap-highlight-color: transparent;
	}

	.leave-btn:hover {
		background: rgba(255, 68, 68, 0.1);
		border-color: rgba(255, 68, 68, 0.5);
	}

	/* ===== LEADERBOARD PREVIEW ===== */

	.leaderboard-preview-list {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.lb-row:hover {
		background: rgba(0, 255, 136, 0.04);
	}

	.lb-name {
		color: #aabbcc;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		text-align: left;
	}

	.lb-score {
		color: #00ff88;
		text-shadow: 0 0 6px rgba(0, 255, 136, 0.3);
		text-align: right;
	}

	.lb-gold .lb-rank,
	.lb-gold .lb-name { color: #ffdd00; }
	.lb-gold .lb-score { color: #ffdd00; text-shadow: 0 0 8px rgba(255, 221, 0, 0.4); }

	.lb-silver .lb-rank,
	.lb-silver .lb-name { color: #c0c0c0; }

	.lb-bronze .lb-rank,
	.lb-bronze .lb-name { color: #cd7f32; }

	/* ===== HOME ===== */
	/* Words beside a window on the game; on a phone, one above the other. */
	.home {
		display: flex;
		flex-direction: column;
		align-items: stretch;
		justify-content: flex-start;
		padding: 0;
		background: #02030f;
	}

	.clip {
		position: relative;
		flex: none;
		aspect-ratio: 8 / 5;
		background: #000208;
	}

	.clip img {
		display: block;
		width: 100%;
		height: 100%;
	}

	.sound-btn {
		position: absolute;
		right: 8px;
		bottom: 8px;
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 44px;
		padding: 0 14px 0 12px;
		font-family: var(--hud-font, monospace);
		font-size: 0.875rem;
		color: #e4edfb;
		background: rgba(6, 12, 32, 0.92);
		border: 1px solid rgba(140, 175, 230, 0.4);
		border-radius: 8px;
		cursor: pointer;
	}

	.sound-btn:hover {
		background: #14224a;
	}

	.sound-btn[aria-pressed='true'] {
		color: #00ff88;
		border-color: rgba(0, 255, 136, 0.5);
	}

	.sound-btn svg {
		width: 20px;
		height: 20px;
	}

	.home-content {
		display: flex;
		flex-direction: column;
		gap: 24px;
		box-sizing: border-box;
		width: 100%;
		max-width: 560px;
		margin: 0 auto;
		padding: 24px 20px calc(var(--safe-bottom, 0px) + 24px);
	}

	.home .org-line {
		justify-content: flex-start;
		gap: 10px;
		margin: 0 0 -16px;
	}

	.home .title {
		margin: 0;
		font-size: clamp(4.25rem, 21vw, 6rem);
		letter-spacing: 0.02em;
		/* The first letter's side bearing would set it in from the text below. */
		text-indent: -0.05em;
	}

	.home .title-game {
		filter: none;
	}

	.lede {
		margin: 0;
		font-size: 1.0625rem;
		line-height: 1.55;
		color: #c3cfe2;
		text-wrap: pretty;
	}

	.actions {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.home .start-btn,
	.discord-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 10px;
		width: 100%;
		max-width: none;
		min-height: 54px;
		margin: 0;
		padding: 0 16px;
		font-family: var(--hud-font, monospace);
		font-size: 1rem;
		font-weight: 700;
		letter-spacing: 1.5px;
		border: 1px solid transparent;
		border-radius: 8px;
		box-shadow: none;
		cursor: pointer;
		transition: background 0.15s, border-color 0.15s;
	}

	.home .solo-btn {
		color: #00140a;
		background: #00ff88;
	}

	.home .solo-btn:hover {
		transform: none;
		background: #5cffb2;
	}

	.home .multiplayer-btn {
		color: #cfe0ff;
		background: rgba(68, 136, 255, 0.16);
		border-color: rgba(104, 158, 255, 0.6);
	}

	.home .multiplayer-btn:hover {
		transform: none;
		background: rgba(68, 136, 255, 0.32);
	}

	.discord-btn {
		letter-spacing: 0.5px;
		color: #fff;
		background: #5865f2;
	}

	.discord-btn:hover {
		background: #6d79f6;
	}

	.discord-icon {
		width: 22px;
		height: 22px;
	}

	.login-prompt {
		margin: -2px 0 0;
		font-size: 0.875rem;
		color: #93a3bd;
	}

	.home button:focus-visible,
	.home a:focus-visible {
		outline: 2px solid #7fe8e0;
		outline-offset: 3px;
	}

	.panel-title {
		display: flex;
		align-items: center;
		gap: 8px;
		margin: 0 0 8px;
		font-family: var(--hud-font, monospace);
		font-size: 0.8125rem;
		font-weight: 700;
		letter-spacing: 1.5px;
		color: #93a3bd;
	}

	.leaderboard-view-all {
		margin-left: auto;
		padding: 8px 0;
		color: #7fb0ff;
		text-decoration: none;
	}

	.leaderboard-view-all:hover {
		color: #00ff88;
	}

	.lb-row {
		display: grid;
		grid-template-columns: 28px 1fr auto 28px;
		gap: 10px;
		padding: 7px 0;
		font-family: var(--hud-font, monospace);
		font-size: 0.875rem;
		font-variant-numeric: tabular-nums;
		border-top: 1px solid rgba(120, 160, 220, 0.14);
	}

	.lb-rank,
	.lb-wave {
		color: #7f8fa8;
	}

	.lb-wave {
		text-align: right;
	}

	.home .dev-login {
		box-sizing: border-box;
		max-width: none;
		margin: 0;
	}

	.home .footer-link {
		align-self: flex-start;
		padding: 8px 0;
		color: #7f8fa8;
	}

	.user-info {
		display: flex;
		flex: none;
		align-items: center;
		align-self: flex-end;
		gap: 10px;
		padding: calc(var(--safe-top, 0px) + 8px) 12px 8px;
	}

	.avatar {
		width: 32px;
		height: 32px;
		border-radius: 50%;
	}

	.username {
		font-family: var(--hud-font, monospace);
		font-size: 0.9375rem;
		color: #00ff88;
	}

	.logout-btn {
		min-height: 32px;
		padding: 0 12px;
		font-family: var(--hud-font, monospace);
		font-size: 0.8125rem;
		color: #b4c2d8;
		background: rgba(140, 170, 220, 0.14);
		border: 0;
		border-radius: 999px;
		cursor: pointer;
	}

	.logout-btn:hover {
		color: #fff;
		background: rgba(140, 170, 220, 0.28);
	}

	@media (min-width: 900px) {
		.home {
			display: grid;
			grid-template-columns: clamp(340px, 27vw, 540px) minmax(0, 1280px);
			justify-content: center;
			align-items: center;
			gap: clamp(32px, 4vw, 96px);
			box-sizing: border-box;
			padding: 0 clamp(24px, 3vw, 72px) 0 clamp(32px, 5vw, 120px);
		}

		.home-content {
			grid-area: 1 / 1;
			max-width: none;
			margin: 0;
			padding: 32px 0;
		}

		.clip {
			grid-area: 1 / 2;
			position: sticky;
			top: 72px;
			justify-self: center;
			/* Never larger than it was filmed, which would blur it, nor taller than
			   the window. */
			width: min(100%, 1280px, (100svh - 144px) * 1.6);
			overflow: hidden;
			border-radius: 12px;
			outline: 1px solid rgba(120, 160, 230, 0.28);
		}

		.sound-btn {
			right: 14px;
			bottom: 14px;
		}

		.home .title {
			font-size: clamp(5.5rem, 8.2vw, 10rem);
		}

		.lede {
			font-size: clamp(1.0625rem, 0.95vw, 1.375rem);
		}

		.user-info {
			position: fixed;
			z-index: 1;
			top: 12px;
			right: clamp(24px, 3vw, 72px);
			padding: 0;
		}
	}
</style>
