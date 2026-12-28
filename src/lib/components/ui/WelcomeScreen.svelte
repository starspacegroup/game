<script lang="ts">
	import { gameState } from '$lib/stores/gameState.svelte';
	import { authState, avatarUrlFor } from '$lib/stores/authState.svelte';
	import logoUrl from '$lib/assets/logo.png';
	import { loadSession } from '$lib/game/lazy';
	import { connectLobby, disconnectLobby, lobbyState, removeRoomFromLobby, reconnectLobby, type LobbyRoomInfo } from '$lib/stores/lobbyClient.svelte';
	import { onMount } from 'svelte';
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
	<div class="welcome-overlay" role="dialog" aria-label="Welcome screen">
		<div class="welcome-content">
			<div class="masthead">
			<div class="org-line">
				<img src={logoUrl} alt="*Space logo" class="org-logo" />
				<span class="org-name">*SPACE</span>
			</div>
			<h1 class="title">
				<span class="title-game">GAME</span>
			</h1>
			</div>

			<picture class="hero">
				<source srcset="/hero-still.svg" media="(prefers-reduced-motion: reduce)" />
				<img
					src="/hero.svg"
					width="600"
					height="460"
					fetchpriority="high"
					alt="Play seen from above: the ship shoots hostiles until they turn into satellites, picks up a shield and multi-shot, and holds a puzzle node while it slides into place."
				/>
			</picture>

			<div class="play">

			{#if viewer}
				<div class="user-info">
					{#if viewer.avatar}
						<img src={viewer.avatar} alt="avatar" class="avatar" />
					{/if}
					<span class="username">{viewer.name}</span>
					<button class="logout-btn" onclick={logout}>Logout</button>
				</div>

				<div class="rooms-section">
						<h3 class="rooms-header"><span class="live-dot" class:connected={lobbyState.connected}></span> ACTIVE GAMES</h3>
						{#if lobbyState.rooms.filter(r => r.playerCount > 0).length > 0}
							<div class="rooms-list">
								{#each lobbyState.rooms.filter(r => r.playerCount > 0) as room (room.id)}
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
						{:else if !lobbyState.connected}
							<div class="rooms-loading">Connecting...</div>
						{:else}
							<div class="rooms-empty">No active games — create one!</div>
						{/if}
					</div>

				<div class="game-modes">
					{#if lobbyJoinError}
						<div class="lobby-error">{lobbyJoinError}</div>
					{/if}
					<button class="start-btn multiplayer-btn" onclick={createMultiplayerRoom} disabled={!mounted || creatingRoom}>
						{creatingRoom ? 'CREATING...' : 'CREATE NEW MULTIPLAYER ROOM'}
					</button>
					<span class="mode-separator" aria-hidden="true">-or-</span>

					<button class="start-btn solo-btn" disabled={!mounted} onclick={() => startGame('solo')}>
						PLAY SOLO
					</button>
				</div>
			{:else}
				<div class="game-modes">
					<button class="start-btn solo-btn" disabled={!mounted} onclick={() => startGame('solo')}>
						PLAY SOLO
					</button>
				</div>

				<p class="login-prompt">Login with Discord to play with others and to keep what you find</p>
				<button class="discord-btn" onclick={loginWithDiscord}>
					<svg class="discord-icon" viewBox="0 0 24 24" fill="currentColor">
						<path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/>
					</svg>
					Login with Discord
				</button>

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

	

			</div>

			<div class="about">
			<!-- Leaderboard preview (visible to all, logged in or not) -->
			{#if topScores.length > 0}
				<div class="rooms-section leaderboard-preview-section">
					<h3 class="rooms-header leaderboard-preview-header">TOP SOLO SCORES</h3>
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
					<a href="/leaderboard" class="leaderboard-view-all">VIEW FULL LEADERBOARD →</a>
				</div>
			{/if}

			<p class="lore">
				Navigate the sphere. Convert the hostile. Decode the hidden pattern.
				<br />
				Alone or together — the puzzle awaits.
			</p>

			<ul class="features" aria-label="Game features">
				<li class="feature">
					<span class="feature-icon" aria-hidden="true">&#9733;</span>
					<span>Convert hostile ships into allied satellites</span>
				</li>
				<li class="feature">
					<span class="feature-icon" aria-hidden="true">&#9830;</span>
					<span>Solve the hidden puzzle — align nodes into a perfect structure</span>
				</li>
				<li class="feature">
					<span class="feature-icon" aria-hidden="true">&#9824;</span>
					<span>Collect power-ups: shields, speed boost, multi-shot</span>
				</li>
				<li class="feature">
					<span class="feature-icon" aria-hidden="true">&#9679;</span>
					<span>Explore a seamless sphere world</span>
				</li>
				<li class="feature">
					<span class="feature-icon" aria-hidden="true">&#9672;</span>
					<span>Collaborate in real-time multiplayer</span>
				</li>
			</ul>

			<div class="footer">
				<a href="https://starspace.group" target="_blank" rel="noopener noreferrer" class="footer-link">starspace.group</a>
			</div>
			</div>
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

	.hero {
		display: block;
		margin: 0 auto var(--spacing-lg, 16px);
		max-width: 600px;
	}

	.hero img {
		display: block;
		width: 100%;
		/* The play button stays on the first screen of a short window. */
		max-height: 46vh;
		border-radius: 14px;
		height: auto;
		object-fit: contain;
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

	.user-info {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: var(--spacing-sm, 8px);
		margin-bottom: var(--spacing-md, 12px);
		flex-wrap: wrap;
	}

	.avatar {
		width: 36px;
		height: 36px;
		border-radius: 50%;
		border: 2px solid #4488ff;
	}

	.username {
		font-family: var(--hud-font, monospace);
		color: #00ff88;
		font-size: var(--font-md, 1rem);
	}

	.logout-btn {
		font-family: var(--hud-font, monospace);
		font-size: var(--font-xs, 0.75rem);
		/* Ensure minimum touch target */
		min-height: var(--touch-target-min, 44px);
		min-width: var(--touch-target-min, 44px);
		padding: var(--spacing-sm, 8px) var(--spacing-md, 12px);
		background: transparent;
		border: 1px solid #8899aa;
		color: #8899aa;
		border-radius: 4px;
		cursor: pointer;
		transition: all 0.2s;
		-webkit-tap-highlight-color: transparent;
	}

	.logout-btn:hover,
	.logout-btn:active {
		border-color: #ff4444;
		color: #ff4444;
	}

	.login-prompt {
		font-size: var(--font-md, 1rem);
		color: #aabbcc;
		margin-bottom: var(--spacing-md, 12px);
	}

	/* Discord button - touch-friendly */
	.discord-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: var(--spacing-sm, 8px);
		/* Touch-friendly sizing */
		min-height: var(--touch-target-comfortable, 48px);
		padding: var(--spacing-md, 12px) var(--spacing-lg, 16px);
		font-family: var(--hud-font, monospace);
		font-size: var(--font-md, 1rem);
		letter-spacing: 1px;
		color: #fff;
		background: #5865F2;
		border: none;
		border-radius: 8px;
		cursor: pointer;
		transition: all 0.2s;
		box-shadow: 0 0 20px rgba(88, 101, 242, 0.3);
		margin-bottom: var(--spacing-lg, 16px);
		-webkit-tap-highlight-color: transparent;
		width: 100%;
		max-width: 320px;
	}

	.discord-btn:hover,
	.discord-btn:active {
		transform: scale(1.02);
		box-shadow: 0 0 30px rgba(88, 101, 242, 0.5);
	}

	.discord-icon {
		width: 20px;
		height: 20px;
		flex-shrink: 0;
	}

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

	.lore {
		font-size: var(--font-sm, 0.875rem);
		color: #aabbcc;
		line-height: 1.6;
		margin-bottom: var(--spacing-lg, 16px);
		font-style: italic;
		padding: 0 var(--spacing-sm, 8px);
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
	.game-modes {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: var(--spacing-md, 12px);
		margin-bottom: var(--spacing-md, 12px);
	}

	.game-modes .start-btn {
		margin-bottom: 0;
	}

	.mode-separator {
		display: block;
		font-family: var(--hud-font, monospace);
		font-size: var(--font-xs, 0.75rem);
		letter-spacing: 2px;
		text-transform: uppercase;
		color: #8899bb;
		opacity: 0.9;
	}

	.solo-btn {
		background: linear-gradient(135deg, #00ff88, #44ffaa);
	}

	.multiplayer-btn {
		background: linear-gradient(135deg, #4488ff, #66aaff);
		box-shadow: 0 0 25px rgba(68, 136, 255, 0.3);
	}

	.multiplayer-btn:hover,
	.multiplayer-btn:active {
		box-shadow: 0 0 40px rgba(68, 136, 255, 0.5);
	}



	/* Rooms section */
	.rooms-section {
		width: 100%;
		max-width: 360px;
		margin: 0 auto var(--spacing-lg, 16px);
	}

	.rooms-header {
		font-family: var(--hud-font, monospace);
		font-size: var(--font-xs, 0.75rem);
		color: #8899bb;
		letter-spacing: 2px;
		margin: 0 0 var(--spacing-sm, 8px) 0;
		text-align: center;
	}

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

	.rooms-loading,
	.rooms-empty {
		font-family: var(--hud-font, monospace);
		font-size: var(--font-sm, 0.875rem);
		color: #8899aa;
		text-align: center;
		padding: var(--spacing-sm, 8px) 0;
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

	.features {
		display: flex;
		flex-direction: column;
		gap: var(--spacing-sm, 8px);
		margin-bottom: var(--spacing-lg, 16px);
		list-style: none;
		padding: 0;
		margin-top: 0;
	}

	.feature {
		font-size: var(--font-sm, 0.875rem);
		color: #99aabb;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: var(--spacing-sm, 8px);
		line-height: 1.4;
	}

	.feature-icon {
		color: #5599ff;
		flex-shrink: 0;
	}

	.footer {
		margin-top: var(--spacing-lg, 16px);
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

		.discord-btn,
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

		.avatar {
			width: 44px;
			height: 44px;
		}

		.discord-btn {
			padding: 14px 28px;
			font-size: 1.05rem;
			letter-spacing: 2px;
			max-width: 360px;
		}

		.discord-icon {
			width: 24px;
			height: 24px;
		}

		.start-btn {
			padding: 14px 40px;
			font-size: 1.1rem;
			letter-spacing: 3px;
			max-width: 360px;
		}

		.lore {
			font-size: 0.95rem;
		}

		.feature {
			font-size: 0.9rem;
		}

		.rooms-section {
			max-width: 400px;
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

		.user-info {
			gap: 14px;
			margin-bottom: 24px;
		}

		.username {
			font-size: 1.1rem;
		}

		.logout-btn {
			font-size: 0.85rem;
			padding: 6px 14px;
			min-height: auto;
			min-width: auto;
		}

		.discord-btn {
			padding: 16px 36px;
			font-size: 1.1rem;
			margin-bottom: 28px;
			width: auto;
		}

		.start-btn {
			padding: 16px 48px;
			font-size: 1.15rem;
			margin-bottom: 12px;
			width: auto;
		}

		.game-modes {
			flex-direction: column;
			justify-content: center;
			gap: var(--spacing-sm, 8px);
		}

		.rooms-section {
			max-width: 460px;
		}

		.rooms-header {
			font-size: 0.9rem;
		}

		.room-btn {
			font-size: 0.95rem;
		}

		.lore {
			font-size: 1rem;
			line-height: 1.7;
			margin-bottom: 28px;
		}

		.feature {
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

		.username {
			font-size: 1.2rem;
		}

		.discord-btn {
			padding: 18px 44px;
			font-size: 1.2rem;
			letter-spacing: 2px;
		}

		.start-btn {
			padding: 18px 56px;
			font-size: 1.25rem;
			letter-spacing: 3px;
		}

		.rooms-section {
			max-width: 560px;
		}

		.rooms-header {
			font-size: 1rem;
		}

		.room-btn {
			font-size: 1.05rem;
		}

		.lore {
			font-size: 1.15rem;
			line-height: 1.8;
		}

		.feature {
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

		.lore {
			font-size: 1.25rem;
		}

		.feature {
			font-size: 1.1rem;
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
	.leaderboard-preview-section {
		margin-top: var(--spacing-lg, 16px);
	}

	.leaderboard-preview-header {
		color: #00ff88 !important;
	}

	.leaderboard-preview-list {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.lb-row {
		display: grid;
		grid-template-columns: 36px 1fr auto 40px;
		align-items: center;
		gap: 8px;
		padding: 6px 10px;
		font-family: var(--hud-font, monospace);
		font-size: 0.7rem;
		border-radius: 4px;
		transition: background 0.15s;
	}

	.lb-row:hover {
		background: rgba(0, 255, 136, 0.04);
	}

	.lb-rank {
		color: #556677;
		font-size: 0.65rem;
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

	.lb-wave {
		color: #556677;
		font-size: 0.6rem;
		text-align: right;
	}

	.lb-gold .lb-rank,
	.lb-gold .lb-name { color: #ffdd00; }
	.lb-gold .lb-score { color: #ffdd00; text-shadow: 0 0 8px rgba(255, 221, 0, 0.4); }

	.lb-silver .lb-rank,
	.lb-silver .lb-name { color: #c0c0c0; }

	.lb-bronze .lb-rank,
	.lb-bronze .lb-name { color: #cd7f32; }

	.leaderboard-view-all {
		display: inline-block;
		margin-top: 10px;
		font-family: var(--hud-font, monospace);
		font-size: 0.6rem;
		letter-spacing: 2px;
		color: #4488ff;
		text-decoration: none;
		transition: color 0.2s;
	}

	.leaderboard-view-all:hover {
		color: #00ff88;
	}
	/* The feature list reads as one left-aligned block, centred as a whole. */
	.features {
		width: fit-content;
		max-width: 100%;
		margin-inline: auto;
		text-align: left;
	}

	.feature {
		justify-content: flex-start;
		align-items: baseline;
	}

	.feature-icon {
		width: 1.2em;
		text-align: center;
	}

	/* Wide screens: words and buttons on the left, the game on the right. */
	@media (min-width: 1024px) {
		.welcome-content {
			display: grid;
			grid-template-columns: minmax(320px, 2fr) 3fr;
			grid-template-rows: auto auto 1fr;
			grid-template-areas: 'head hero' 'play hero' 'about hero';
			column-gap: 48px;
			max-width: 1280px;
			padding: 0;
		}

		.masthead {
			grid-area: head;
		}

		.play {
			grid-area: play;
		}

		.about {
			grid-area: about;
		}

		.hero {
			grid-area: hero;
			align-self: start;
			position: sticky;
			top: 0;
			width: 100%;
			max-width: none;
			margin: 0;
		}

		.hero img {
			max-height: none;
		}

		.play .start-btn,
		.play .discord-btn {
			width: 100%;
			max-width: 360px;
			padding-inline: 8px;
			font-size: 0.95rem;
			letter-spacing: 0.5px;
			white-space: nowrap;
		}
	}

	/* Full screens: the game in the middle, as large as the window allows. */
	@media (min-width: 1400px) {
		.welcome-content {
			/* Height of the drawing when it fills the window, turned into its width. */
			--hero-width: min(calc(100vw - 800px), calc((100dvh - 48px) * 600 / 460));
			grid-template-columns: minmax(320px, 1fr) var(--hero-width) minmax(320px, 1fr);
			grid-template-rows: 1fr auto auto 1fr;
			grid-template-areas:
				'. hero about'
				'head hero about'
				'play hero about'
				'. hero about';
			column-gap: 40px;
			max-width: none;
		}

		.hero {
			position: static;
		}

		.about {
			align-self: center;
		}

		.masthead,
		.play,
		.about {
			width: 100%;
			max-width: 420px;
			justify-self: center;
		}

		.lore {
			font-size: 1.1rem;
		}

		.lore br {
			display: none;
		}

		/* The name has to fit its column. */
		.title {
			font-size: 5.25rem;
			letter-spacing: 4px;
		}

		.lb-row {
			font-size: 0.85rem;
		}
	}
</style>
