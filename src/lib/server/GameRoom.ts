/// <reference types="@cloudflare/workers-types" />
import { internalRequest, isInternal, openTicket, TICKET_HEADER, type Ticket } from './access';
/**
 * Cloudflare Durable Object for real-time multiplayer game room
 * Server-authoritative game state with 20 tick/sec simulation
 */

import type {
  PlayerState,
  AsteroidState,
  NpcState,
  LaserState,
  PuzzleNodeState,
  PowerUpState,
  WorldState,
  Vector3,
  ClientMessage,
  ServerMessage,
  InputMessage,
  RoomEvent,
  RoomPhase
} from '../shared/protocol';

import {
  SPHERE_RADIUS,
  TICK_INTERVAL,
  MAX_PLAYERS,
  ASTEROID_COUNT,
  NODE_ALIGN_RATE,
  NODE_CONNECT_DIST,
  SATELLITE_ALIGN_RATE
} from '../shared/protocol';

import {
  generateWorld,
  generatePuzzleNodes,
  createPlayerState,
  respawnAsteroid,
  respawnPowerUp,
  respawnNpc,
  BASE_PLAYER_SPEED,
  BOOSTED_PLAYER_SPEED,
  SPEED_BOOST_MS
} from './worldGenerator';

import { E8_TOTAL_WAVES } from '../game/e8';
import { threatForWave, PLAYER_LASER_DAMAGE } from '../game/threat';

interface PlayerSession {
  id: string;
  username: string;
  lastInput: InputMessage | null;
  lastPing: number;
}

interface StoredState {
  asteroids: AsteroidState[];
  npcs: NpcState[];
  puzzleNodes: PuzzleNodeState[];
  powerUps: PowerUpState[];
  players: PlayerState[];
  puzzleProgress: number;
  puzzleSolved: boolean;
  wave: number;
  tick: number;
}

// ==========================================
// Storage lifecycle — Cloudflare bills SQLite-backed DO storage, so an
// abandoned room must not keep its data forever.
//
// The graceful paths (last player leaves, room ends, admin terminates) already
// call deleteAll(). They are not enough: this DO uses the WebSocket
// *hibernation* API, and `sessions` is in-memory only — it is never rebuilt
// from getWebSockets() after an eviction. So a room that hibernates and then
// loses its last socket hits `sessions.get(ws) === undefined` in
// webSocketClose() and skips cleanup entirely. A room configured but never
// joined leaks the same way: /configure writes storage, and nothing ever
// deletes it. The alarm below is the backstop that catches every such case.
// ==========================================

/** Wipe a room once it has had no connected sockets for this long. */
const IDLE_TTL_MS = 30 * 60 * 1000;
/** How often the alarm re-checks a room that is still live or not yet stale. */
const IDLE_CHECK_MS = 10 * 60 * 1000;
/**
 * Safety-net save while a game is running, in ticks (20/sec). Real saves are
 * driven by transitions (join/leave, wave, phase); this only bounds how much
 * progress an eviction can lose. Was every 100 ticks (~5s) — 24× the writes.
 */
const SAVE_INTERVAL_TICKS = 2400;

// ==========================================
// Sphere math helpers (plain objects, no THREE.js)
// ==========================================

/** Project position onto sphere surface (mutating) */
function projectToSphereM(pos: Vector3): void {
  const len = Math.sqrt(pos.x * pos.x + pos.y * pos.y + pos.z * pos.z);
  if (len < 0.001) { pos.x = 0; pos.y = 0; pos.z = SPHERE_RADIUS; return; }
  const scale = SPHERE_RADIUS / len;
  pos.x *= scale; pos.y *= scale; pos.z *= scale;
}

/** Chord distance between two 3D points */
function sphereDistance(a: Vector3, b: Vector3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** Get tangent frame (east, north, normal) at a position on the sphere.
 *  Uses Y-up reference with smooth blend to Z-up near the Y-axis poles. */
function getTangentFrame(pos: Vector3): { east: Vector3; north: Vector3; normal: Vector3; } {
  const len = Math.sqrt(pos.x * pos.x + pos.y * pos.y + pos.z * pos.z);
  const normal = len > 0.001
    ? { x: pos.x / len, y: pos.y / len, z: pos.z / len }
    : { x: 0, y: 0, z: 1 };

  // Smooth blend between Y-up and Z-up references near the poles
  let ux: number, uy: number, uz: number;
  const absY = Math.abs(normal.y);
  if (absY > 0.999) {
    ux = 0; uy = 0; uz = 1;
  } else if (absY > 0.9) {
    const t = (absY - 0.9) / (0.999 - 0.9);
    const smooth = t * t * (3 - 2 * t);
    ux = 0; uy = 1 - smooth; uz = smooth;
    const rlen = Math.sqrt(uy * uy + uz * uz);
    uy /= rlen; uz /= rlen;
  } else {
    ux = 0; uy = 1; uz = 0;
  }

  // east = cross(ref, normal)
  let ex = uy * normal.z - uz * normal.y;
  let ey = uz * normal.x - ux * normal.z;
  let ez = ux * normal.y - uy * normal.x;
  const elen = Math.sqrt(ex * ex + ey * ey + ez * ez);
  if (elen > 0) { ex /= elen; ey /= elen; ez /= elen; }

  // north = cross(normal, east)
  const nx = normal.y * ez - normal.z * ey;
  const ny = normal.z * ex - normal.x * ez;
  const nz = normal.x * ey - normal.y * ex;

  return {
    east: { x: ex, y: ey, z: ez },
    north: { x: nx, y: ny, z: nz },
    normal
  };
}

/** Move a position on the sphere by dx (east) and dy (north) in tangent frame */
function moveSphere(pos: Vector3, dx: number, dy: number): void {
  const frame = getTangentFrame(pos);
  pos.x += frame.east.x * dx + frame.north.x * dy;
  pos.y += frame.east.y * dx + frame.north.y * dy;
  pos.z += frame.east.z * dx + frame.north.z * dy;
  projectToSphereM(pos);
}

/** Get direction vector from one sphere position to another */
function sphereDirection(from: Vector3, to: Vector3): { dx: number; dy: number; dz: number; dist: number; } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
  return { dx, dy, dz, dist };
}

/** Move position toward target on sphere surface by a given speed and deltaTime */
function moveToward(pos: Vector3, target: Vector3, speed: number, dt: number): void {
  const dir = sphereDirection(pos, target);
  if (dir.dist < 0.01) return;
  const step = Math.min(speed * dt, dir.dist);
  pos.x += (dir.dx / dir.dist) * step;
  pos.y += (dir.dy / dir.dist) * step;
  pos.z += (dir.dz / dir.dist) * step;
  projectToSphereM(pos);
}

/** Project an interior point to the sphere surface (returns new object) */
function projectToSurfaceV(pos: Vector3): Vector3 {
  const len = Math.sqrt(pos.x * pos.x + pos.y * pos.y + pos.z * pos.z);
  if (len < 0.001) return { x: 0, y: 0, z: SPHERE_RADIUS };
  const scale = SPHERE_RADIUS / len;
  return { x: pos.x * scale, y: pos.y * scale, z: pos.z * scale };
}

export class GameRoom implements DurableObject {
  private state: DurableObjectState;
  private env: Record<string, unknown>;
  private sessions: Map<WebSocket, PlayerSession> = new Map();

  // Full world state
  private tick: number = 0;
  private players: Map<string, PlayerState> = new Map();
  private asteroids: AsteroidState[] = [];
  private npcs: NpcState[] = [];
  private lasers: LaserState[] = [];
  private puzzleNodes: PuzzleNodeState[] = [];
  private powerUps: PowerUpState[] = [];
  private puzzleProgress: number = 0;
  private puzzleSolved: boolean = false;
  private wave: number = 1;

  // Game loop
  private tickInterval: ReturnType<typeof setInterval> | null = null;
  private lastTickTime: number = 0;
  private worldInitialized: boolean = false;
  private roomCode: string = '';
  private roomStartTime: number = 0;
  private roomEnded: boolean = false;
  /** Tick at which all players died — endRoom triggers after a short delay */
  private allDeadSinceTick: number = 0;

  // Lobby phase
  private phase: RoomPhase = 'lobby';
  private hostId: string = '';
  private isPrivate: boolean = true;
  private lobbyPlayers: Map<string, { id: string; username: string; avatarUrl?: string; }> = new Map();

  /** Event log for post-game review */
  private eventLog: RoomEvent[] = [];

  /** Last time this room saw a connection or a meaningful transition. */
  private lastActivity: number = Date.now();

  constructor(state: DurableObjectState, env?: Record<string, unknown>) {
    this.state = state;
    this.env = env || {};

    // Restore game state from storage
    this.state.blockConcurrencyWhile(async () => {
      const stored = await this.state.storage.get<StoredState>('worldState');
      if (stored) {
        this.asteroids = stored.asteroids;
        this.npcs = stored.npcs;
        this.puzzleNodes = stored.puzzleNodes;
        this.powerUps = stored.powerUps;
        this.puzzleProgress = stored.puzzleProgress;
        this.puzzleSolved = stored.puzzleSolved;
        this.wave = stored.wave;
        this.tick = stored.tick;
        this.worldInitialized = true;
        this.phase = 'playing'; // If world was stored, game was in progress

        // Restore players (they'll rejoin via WebSocket)
        for (const player of stored.players) {
          this.players.set(player.id, player);
        }

        // Re-assign converted NPCs to nearest nodes (fixes stale targets from old code)
        for (const npc of this.npcs) {
          if (npc.converted && !npc.destroyed) {
            npc.targetNodeId = this.findBestNodeForNpc(npc);
          }
        }
      }

      const roomCode = await this.state.storage.get<string>('roomCode');
      if (roomCode) this.roomCode = roomCode;

      const hostId = await this.state.storage.get<string>('hostId');
      if (hostId) this.hostId = hostId;

      const isPrivate = await this.state.storage.get<boolean>('isPrivate');
      if (isPrivate !== undefined) this.isPrivate = isPrivate;

      const phase = await this.state.storage.get<RoomPhase>('phase');
      if (phase) this.phase = phase;

      const lastActivity = await this.state.storage.get<number>('lastActivity');
      // No stored value means a room from before this field existed, or one
      // configured but never joined. Treat "now" as the baseline so it gets a
      // full idle window rather than being wiped the moment it wakes.
      this.lastActivity = lastActivity ?? Date.now();
      if (lastActivity === undefined) {
        // Stamp it once, or the clock restarts on every wake: an idle room that
        // gets evicted and re-instantiated (by a status poll, a lobby listing,
        // anything) would look brand new each time and could never age out.
        await this.state.storage.put('lastActivity', this.lastActivity);
      }

      const roomEnded = await this.state.storage.get<boolean>('roomEnded');
      if (roomEnded) {
        this.roomEnded = true;
        // Room was ended before DO hibernated — clean up on restore
        await this.notifyLobbyDelete();
        try { await this.state.storage.deleteAlarm(); } catch { /* already gone */ }
        await this.state.storage.deleteAll();
        return;
      }

      // Rebuild sessions from any sockets that survived the eviction, and pick
      // the game back up if one was running.
      this.ensureSessions();

      // Any room that wakes up gets an idle alarm, even one created long before
      // this code existed. Without this, a stale room that is never touched
      // again has no alarm pending and would keep its storage forever — waking
      // it once (a /status call is enough) is all it takes to schedule cleanup.
      await this.ensureAlarm();
    });
  }

  // ==========================================
  // Session recovery
  // ==========================================

  /**
   * Rebuild `sessions` from the sockets themselves.
   *
   * `sessions` is in-memory, and this DO accepts sockets through the
   * hibernation API — so an eviction keeps every WebSocket open while wiping
   * the map. Everything keyed on a session lookup then failed silently: inputs
   * were dropped, nobody moved, and `start-game` returned without a word. The
   * client could not even detect it, because the socket never closed.
   *
   * Each socket carries its own identity via serializeAttachment() at join
   * time, so the map can always be reconstructed from getWebSockets().
   */
  private restoreSessions(): void {
    for (const ws of this.state.getWebSockets()) {
      if (this.sessions.has(ws)) continue;
      let att: { id?: string; username?: string; } | null = null;
      try {
        att = ws.deserializeAttachment() as { id?: string; username?: string; } | null;
      } catch {
        att = null;
      }
      if (!att?.id) continue; // Connected but never sent 'join' — nothing to restore.
      this.sessions.set(ws, {
        id: att.id,
        username: att.username || 'Player',
        lastInput: null,
        lastPing: Date.now()
      });
    }
  }

  /**
   * Restore sessions if the socket count has outrun the map, then resume the
   * tick loop if a game was in progress. Cheap enough to call on every inbound
   * message: the comparison short-circuits in the normal case.
   */
  private ensureSessions(): void {
    if (this.sessions.size < this.state.getWebSockets().length) {
      this.restoreSessions();
    }
    if (this.phase === 'playing' && !this.roomEnded && this.sessions.size > 0 && !this.tickInterval) {
      this.startGameLoop();
    }
  }

  // ==========================================
  // Storage lifecycle
  // ==========================================

  /**
   * Note that something meaningful happened, and make sure an alarm is pending
   * so an abandoned room is eventually wiped.
   *
   * `lastActivity` is deliberately *not* written on every call — that would
   * trade one storage-cost problem for another. It rides along with the next
   * saveState(), and the alarm falls back to the room's own start time, so the
   * worst case is one extra IDLE_CHECK_MS cycle before cleanup.
   */
  private async touchActivity(): Promise<void> {
    this.lastActivity = Date.now();
    await this.ensureAlarm();
  }

  /** Schedule the idle check unless one is already pending (avoids a write). */
  private async ensureAlarm(): Promise<void> {
    try {
      const existing = await this.state.storage.getAlarm();
      if (existing === null) {
        await this.state.storage.setAlarm(Date.now() + IDLE_CHECK_MS);
      }
    } catch {
      // Alarms unavailable (older local runtime) — the graceful paths still run.
    }
  }

  /** Current SQLite footprint, for the cost telemetry. 0 if unavailable. */
  private databaseSize(): number {
    try {
      return (this.state.storage as unknown as { sql?: { databaseSize: number; }; }).sql?.databaseSize ?? 0;
    } catch {
      return 0;
    }
  }

  /**
   * Idle sweep. Runs whether or not the room hibernated, and reads live socket
   * count from getWebSockets() rather than the in-memory `sessions` map, which
   * does not survive eviction.
   */
  async alarm(): Promise<void> {
    const sockets = this.state.getWebSockets().length;
    const idleFor = Date.now() - this.lastActivity;

    if (sockets === 0 && idleFor >= IDLE_TTL_MS) {
      console.log(JSON.stringify({
        event: 'room-storage-reclaimed',
        roomCode: this.roomCode,
        idleMinutes: Math.round(idleFor / 60000),
        databaseSize: this.databaseSize()
      }));

      this.stopGameLoop();
      this.roomEnded = true;
      await this.notifyLobbyDelete();
      // Alarm before storage. deleteAll() does not cancel a pending alarm, so
      // it has to be dropped explicitly or the DO wakes forever on an empty
      // room. Doing it first also keeps the runtime quiet — calling deleteAll()
      // while an alarm is still set logs "deleteAll() called on ActorSqlite
      // with an alarm still set" on every teardown.
      try { await this.state.storage.deleteAlarm(); } catch { /* already gone */ }
      await this.state.storage.deleteAll();
      return;
    }

    // Still live, or not stale yet — look again later.
    await this.state.storage.setAlarm(Date.now() + IDLE_CHECK_MS);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // WebSocket upgrade
    if (request.headers.get('Upgrade') === 'websocket') {
      return this.handleWebSocket(request, url);
    }

    // HTTP endpoints for debugging/status
    if (['/admin-detail', '/configure', '/terminate'].includes(url.pathname)
      && !(await isInternal(request, this.env.SESSION_SECRET))) {
      return new Response('Forbidden', { status: 403 });
    }

    if (url.pathname === '/status') {
      // Use sessions.size for actual connected players (not stored players
      // who may have disconnected but whose state is kept for rejoin)
      const connectedCount = this.sessions.size;
      // In lobby phase, also count lobby players if sessions haven't sent 'join' yet
      const playerCount = this.phase === 'lobby'
        ? Math.max(connectedCount, this.lobbyPlayers.size)
        : connectedCount;
      return Response.json({
        roomCode: this.roomCode,
        phase: this.roomEnded ? 'ended' : this.phase,
        isPrivate: this.isPrivate,
        hostId: this.hostId,
        playerCount,
        tick: this.tick,
        players: this.phase === 'lobby'
          ? Array.from(this.lobbyPlayers.values()).map(p => ({
            id: p.id,
            username: p.username,
            score: 0,
            health: 100
          }))
          : Array.from(this.players.values()).map(p => ({
            id: p.id,
            username: p.username,
            score: p.score,
            health: p.health
          })),
        asteroidCount: this.asteroids.filter(a => !a.destroyed).length,
        npcCount: this.npcs.filter(n => !n.destroyed).length,
        puzzleProgress: this.puzzleProgress,
        puzzleSolved: this.puzzleSolved,
        wave: this.wave,
        // Cost telemetry — this is the number Cloudflare bills on. Exposed here
        // so a bloated room can be found without guessing.
        databaseSize: this.databaseSize(),
        connectedSockets: this.state.getWebSockets().length,
        idleMinutes: Math.round((Date.now() - this.lastActivity) / 60000)
      });
    }

    // HTTP: full state dump for superadmin dashboard
    if (url.pathname === '/admin-detail') {
      return Response.json({
        roomCode: this.roomCode,
        phase: this.phase,
        isPrivate: this.isPrivate,
        hostId: this.hostId,
        tick: this.tick,
        wave: this.wave,
        puzzleProgress: this.puzzleProgress,
        puzzleSolved: this.puzzleSolved,
        connectedSockets: this.state.getWebSockets().length,
        players: this.phase === 'lobby'
          ? Array.from(this.lobbyPlayers.values())
          : Array.from(this.players.values()).map(p => ({
            id: p.id,
            username: p.username,
            avatarUrl: p.avatarUrl,
            position: p.position,
            velocity: p.velocity,
            health: p.health,
            maxHealth: p.maxHealth,
            score: p.score,
            speed: p.speed,
            damageCooldownUntil: p.damageCooldownUntil,
            lastProcessedInput: p.lastProcessedInput
          })),
        asteroids: this.asteroids.map(a => ({
          id: a.id,
          position: a.position,
          radius: a.radius,
          health: a.health,
          maxHealth: a.maxHealth,
          destroyed: a.destroyed
        })),
        npcs: this.npcs.map(n => ({
          id: n.id,
          position: n.position,
          health: n.health,
          maxHealth: n.maxHealth,
          destroyed: n.destroyed,
          converted: n.converted,
          conversionProgress: n.conversionProgress,
          targetNodeId: n.targetNodeId
        })),
        lasers: this.lasers.map(l => ({
          id: l.id,
          ownerId: l.ownerId,
          life: l.life
        })),
        puzzleNodes: this.puzzleNodes.map(pn => ({
          id: pn.id,
          position: pn.position,
          targetPosition: pn.targetPosition,
          connected: pn.connected,
          color: pn.color,
          wave: pn.wave,
          e8Index: pn.e8Index
        })),
        powerUps: this.powerUps.map(pu => ({
          id: pu.id,
          position: pu.position,
          type: pu.type,
          collected: pu.collected
        })),
        eventLog: this.eventLog
      });
    }

    // HTTP: configure room (called by rooms API right after creation)
    if (url.pathname === '/configure' && request.method === 'POST') {
      const body = await request.json() as { hostId?: string; isPrivate?: boolean; roomCode?: string; };
      if (body.hostId) {
        this.hostId = body.hostId;
        this.state.storage.put('hostId', body.hostId);
      }
      if (body.isPrivate !== undefined) {
        this.isPrivate = body.isPrivate;
        this.state.storage.put('isPrivate', body.isPrivate);
      }
      if (body.roomCode) {
        this.roomCode = body.roomCode;
        this.state.storage.put('roomCode', body.roomCode);
      }
      this.phase = 'lobby';
      this.state.storage.put('phase', 'lobby');
      // A room can be configured and then never joined. Start the idle clock
      // here or that storage would never be reclaimed.
      await this.touchActivity();
      await this.state.storage.put('lastActivity', this.lastActivity);
      return Response.json({ success: true });
    }

    // Admin: terminate room and disconnect all players
    if (url.pathname === '/terminate' && request.method === 'POST') {
      this.stopGameLoop();
      this.roomEnded = true;

      for (const ws of this.state.getWebSockets()) {
        try {
          ws.close(1000, 'Room terminated by admin');
        } catch {
          // Already closed
        }
      }
      this.sessions.clear();
      this.players.clear();

      // Notify lobby to remove this room
      await this.notifyLobbyDelete();

      // Same order and reason as alarm(). Without the deleteAlarm() the room
      // keeps waking every IDLE_CHECK_MS forever: the wake cold-starts the DO,
      // `lastActivity` reads undefined from the wiped storage and is reset to
      // now (and written back, re-creating a row), so idleFor is always ~0 and
      // alarm() takes its "not stale yet" branch and re-arms. Eviction between
      // wakes makes that permanent rather than self-healing after IDLE_TTL_MS.
      try { await this.state.storage.deleteAlarm(); } catch { /* already gone */ }
      await this.state.storage.deleteAll();

      return Response.json({ success: true });
    }

    return new Response('Game Room Durable Object', { status: 200 });
  }

  private async handleWebSocket(request: Request, url: URL): Promise<Response> {
    // Who this is comes from a ticket Pages signed, never from the client.
    const ticket = await openTicket(request.headers.get(TICKET_HEADER), this.env.SESSION_SECRET);
    if (!ticket) {
      return new Response('Sign in to play multiplayer', { status: 401 });
    }

    // Reject connections to ended/terminated rooms
    if (this.roomEnded) {
      const pair = new WebSocketPair();
      const [client, server] = [pair[0], pair[1]];
      this.state.acceptWebSocket(server);
      // Send error and close immediately so the client gets feedback
      try {
        server.send(JSON.stringify({
          type: 'error',
          code: 'room-ended',
          message: 'This room has ended and is no longer available.'
        }));
        server.close(4004, 'room-ended');
      } catch {
        // Already closed
      }
      return new Response(null, { status: 101, webSocket: client });
    }

    // Check max players
    if (this.sessions.size >= MAX_PLAYERS) {
      return new Response('Room is full', { status: 503 });
    }

    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];

    // Accept the WebSocket
    this.state.acceptWebSocket(server);
    server.serializeAttachment({ auth: ticket });

    // Extract room code from URL if provided
    const roomCode = url.searchParams.get('room');
    if (roomCode && !this.roomCode) {
      this.roomCode = roomCode;
      this.state.storage.put('roomCode', roomCode);
    }

    // Keep the room out of the idle sweep while someone is connected, and make
    // sure an alarm exists even for rooms that only ever see WebSocket traffic.
    this.lastActivity = Date.now();
    void this.ensureAlarm();

    return new Response(null, { status: 101, webSocket: client });
  }

  /**
   * Initialize the world if this is the first player
   */
  private initializeWorld(): void {
    if (this.worldInitialized) return;

    const world = generateWorld(1);
    this.asteroids = world.asteroids;
    this.npcs = world.npcs;
    for (const npc of this.npcs) npc.health = npc.maxHealth = threatForWave(1).health;
    this.puzzleNodes = world.puzzleNodes;
    this.powerUps = world.powerUps;
    this.worldInitialized = true;
    this.roomStartTime = Date.now();

    // Persist initial state
    this.saveState();
  }

  /**
   * Drop expired speed boosts. Driven by the tick rather than a timer so it
   * still runs for boosts that were granted before an eviction.
   */
  private expireBuffs(): void {
    const now = Date.now();
    for (const player of this.players.values()) {
      if (player.speedBoostUntil) {
        if (now >= player.speedBoostUntil) {
          player.speed = BASE_PLAYER_SPEED;
          player.speedBoostUntil = 0;
        }
      } else if (player.speed > BASE_PLAYER_SPEED) {
        // No expiry recorded but still boosted: state left behind by the old
        // setTimeout version, where an eviction stranded the boost forever.
        player.speed = BASE_PLAYER_SPEED;
      }
    }
  }

  /**
   * Start the game loop when first player joins
   */
  private startGameLoop(): void {
    if (this.tickInterval) return;

    this.lastTickTime = Date.now();
    this.tickInterval = setInterval(() => this.gameTick(), TICK_INTERVAL);
  }

  /**
   * Stop the game loop when all players leave
   */
  private stopGameLoop(): void {
    if (this.tickInterval) {
      clearInterval(this.tickInterval);
      this.tickInterval = null;
    }
  }

  /**
   * Main game tick - runs at 20 ticks/sec
   */
  private gameTick(): void {
    if (this.roomEnded) return;

    const now = Date.now();
    const deltaTime = (now - this.lastTickTime) / 1000;
    this.lastTickTime = now;
    this.tick++;

    // Expire timed buffs before movement uses `speed`
    this.expireBuffs();

    // Process player inputs
    this.updatePlayers(deltaTime);

    // Update world entities
    this.updateAsteroids(deltaTime);
    this.updateNpcs(deltaTime);
    this.updateLasers(deltaTime);

    // Check collisions
    this.handleCollisions();

    // Respawn destroyed entities
    this.handleRespawns();

    // Broadcast state to all players
    this.broadcastState();

    // Send room stats to dead players every 10 ticks (~333ms)
    if (this.tick % 10 === 0) {
      this.broadcastRoomStats();
    }

    // Check if all active players are dead (failsafe for endRoom)
    if (this.tick % 20 === 0) {
      this.checkAllDead();
    }

    // Safety net only. Meaningful transitions (join, leave, wave, phase) save
    // as they happen — see saveState() callers. This bounds how much an
    // eviction can lose without writing the whole world every 5 seconds.
    if (this.tick % SAVE_INTERVAL_TICKS === 0) {
      this.saveState();
    }
  }

  /**
   * Update player positions based on inputs (world-space velocity from client)
   */
  private updatePlayers(deltaTime: number): void {
    for (const session of this.sessions.values()) {
      const player = this.players.get(session.id);
      if (!player || player.health <= 0) continue;

      const input = session.lastInput;
      if (!input) {
        player.velocity.x = 0;
        player.velocity.y = 0;
        player.velocity.z = 0;
        if (player.shootCooldown > 0) player.shootCooldown -= deltaTime;
        continue;
      }

      // Track which client input we processed (for reconciliation)
      player.lastProcessedInput = input.tick;

      // Direct rotation from client
      player.rotation.z = input.rotateZ;

      // Use world-space velocity from client if available (new protocol).
      // This eliminates frame mismatch: the client computes the velocity
      // using its parallel-transported frame, and we apply it directly.
      const hasWorldVel = input.velX !== undefined && input.velY !== undefined && input.velZ !== undefined;

      if (hasWorldVel) {
        // Clamp velocity magnitude for anti-cheat
        const maxSpeed = player.speed * 2.0; // allow boost
        const velMag = Math.sqrt(input.velX * input.velX + input.velY * input.velY + input.velZ * input.velZ);
        let vx = input.velX, vy = input.velY, vz = input.velZ;
        if (velMag > maxSpeed) {
          const scale = maxSpeed / velMag;
          vx *= scale; vy *= scale; vz *= scale;
        }

        // Apply world-space velocity directly
        player.position.x += vx * deltaTime;
        player.position.y += vy * deltaTime;
        player.position.z += vz * deltaTime;
        projectToSphereM(player.position);

        // Store velocity for broadcast
        player.velocity.x = vx;
        player.velocity.y = vy;
        player.velocity.z = vz;
      } else {
        // Fallback: old protocol (rotateX/rotateY as tangent-frame components)
        const speed = player.speed;
        let moveX = input.rotateX;
        let moveY = input.rotateY;
        const moveMag = Math.sqrt(moveX * moveX + moveY * moveY);
        if (moveMag > 1) { moveX /= moveMag; moveY /= moveMag; }
        const dx = moveX * speed * deltaTime;
        const dy = moveY * speed * deltaTime;
        if (Math.abs(dx) > 0.001 || Math.abs(dy) > 0.001) {
          moveSphere(player.position, dx, dy);
        }
        player.velocity.x = moveX * speed;
        player.velocity.y = moveY * speed;
        player.velocity.z = 0;
      }

      // Update shoot cooldown
      if (player.shootCooldown > 0) {
        player.shootCooldown -= deltaTime;
      }
    }
  }

  /**
   * Update asteroid positions and rotations (drift on sphere surface)
   */
  private updateAsteroids(deltaTime: number): void {
    for (const asteroid of this.asteroids) {
      if (asteroid.destroyed) continue;

      // Drift on sphere surface using world-space velocity (avoids tangent-frame discontinuity at poles)
      asteroid.position.x += asteroid.velocity.x * deltaTime;
      asteroid.position.y += asteroid.velocity.y * deltaTime;
      asteroid.position.z += asteroid.velocity.z * deltaTime;
      projectToSphereM(asteroid.position);

      // Re-project velocity into tangent plane to keep it tangent after sphere projection
      const len = Math.sqrt(asteroid.position.x ** 2 + asteroid.position.y ** 2 + asteroid.position.z ** 2);
      if (len > 0.001) {
        const nx = asteroid.position.x / len, ny = asteroid.position.y / len, nz = asteroid.position.z / len;
        const dot = asteroid.velocity.x * nx + asteroid.velocity.y * ny + asteroid.velocity.z * nz;
        asteroid.velocity.x -= dot * nx;
        asteroid.velocity.y -= dot * ny;
        asteroid.velocity.z -= dot * nz;
      }

      // Update rotation
      asteroid.rotation.x += asteroid.rotationSpeed.x * deltaTime;
      asteroid.rotation.y += asteroid.rotationSpeed.y * deltaTime;
      asteroid.rotation.z += asteroid.rotationSpeed.z * deltaTime;
    }
  }

  /**
   * Update NPC AI and positions (sphere movement)
   */
  private updateNpcs(deltaTime: number): void {
    const playerArray = Array.from(this.players.values()).filter(p => p.health > 0);

    for (const npc of this.npcs) {
      if (npc.destroyed) continue;

      if (npc.converted) {
        this.updateConvertedNpc(npc, deltaTime);
        continue;
      }

      // Handle conversion animation
      if (npc.conversionProgress > 0 && npc.conversionProgress < 1) {
        npc.conversionProgress += deltaTime * 2;
        if (npc.conversionProgress >= 1) {
          npc.converted = true;
          npc.conversionProgress = 1;
          npc.velocity = { x: 0, y: 0, z: 0 };
          npc.targetNodeId = this.findBestNodeForNpc(npc);

          this.logEvent('npc-converted', undefined, `NPC ${npc.id} converted to ally`);

          this.broadcast({
            type: 'npc-converted',
            npcId: npc.id,
            convertedBy: '',
            targetNodeId: npc.targetNodeId || ''
          });
        }
        npc.rotation.z += deltaTime * 10;
        continue;
      }

      // Hostile NPCs chase nearest player
      this.updateHostileNpc(npc, playerArray);

      // Move NPC on sphere surface using world-space velocity (avoids tangent-frame discontinuity at poles)
      const vMag = Math.sqrt(npc.velocity.x ** 2 + npc.velocity.y ** 2 + npc.velocity.z ** 2);
      if (vMag > 0.01) {
        npc.position.x += npc.velocity.x * deltaTime;
        npc.position.y += npc.velocity.y * deltaTime;
        npc.position.z += npc.velocity.z * deltaTime;
        projectToSphereM(npc.position);
      }

      // Update shoot cooldown
      if (npc.shootCooldown > 0) {
        npc.shootCooldown -= deltaTime;
      }
    }
  }

  private updateConvertedNpc(npc: NpcState, deltaTime: number): void {
    // Reassign if we have no target or the current target is already connected
    const currentTarget = npc.targetNodeId ? this.puzzleNodes.find(n => n.id === npc.targetNodeId) : null;
    if (!currentTarget || currentTarget.connected) {
      this.reassignConvertedNpc(npc);
      if (!npc.targetNodeId) return; // No unconnected nodes left
    }

    const targetNode = this.puzzleNodes.find(n => n.id === npc.targetNodeId)!;

    // NPC stays on the sphere surface.
    // Orbit the surface point directly above the puzzle node.
    const surfaceTarget = projectToSurfaceV(targetNode.position);
    const dist = sphereDistance(npc.position, surfaceTarget);

    if (dist > npc.orbitDistance + 2) {
      // Navigate on sphere surface toward the point above the node
      const navSpeed = 6 * 3;
      moveToward(npc.position, surfaceTarget, navSpeed, deltaTime);

      // Face toward target
      const dir = sphereDirection(npc.position, surfaceTarget);
      const frame = getTangentFrame(npc.position);
      const localX = dir.dx * frame.east.x + dir.dy * frame.east.y + dir.dz * frame.east.z;
      const localY = dir.dx * frame.north.x + dir.dy * frame.north.y + dir.dz * frame.north.z;
      npc.rotation.z = Math.atan2(localX, -localY);
    } else {
      // Orbit on sphere surface above the node
      npc.orbitAngle += deltaTime * 1.5;
      const frame = getTangentFrame(surfaceTarget);
      const ox = Math.cos(npc.orbitAngle) * npc.orbitDistance;
      const oy = Math.sin(npc.orbitAngle) * npc.orbitDistance;
      npc.position.x = surfaceTarget.x + frame.east.x * ox + frame.north.x * oy;
      npc.position.y = surfaceTarget.y + frame.east.y * ox + frame.north.y * oy;
      npc.position.z = surfaceTarget.z + frame.east.z * ox + frame.north.z * oy;
      projectToSphereM(npc.position);

      npc.rotation.z = npc.orbitAngle + Math.PI / 2;
      npc.velocity.x = 0;
      npc.velocity.y = 0;

      // Work the node, continuously. This used to be bolted onto the hint
      // timer — 1% of the gap every 4-7 seconds — so a satellite's contribution
      // arrived in random jerks and totalled about 1/165th of a player. Aligning
      // is the job; hinting is chatter, and they should not share a clock.
      if (!targetNode.connected) {
        const step = 1 - Math.pow(1 - SATELLITE_ALIGN_RATE, deltaTime);
        targetNode.position.x += (targetNode.targetPosition.x - targetNode.position.x) * step;
        targetNode.position.y += (targetNode.targetPosition.y - targetNode.position.y) * step;
        targetNode.position.z += (targetNode.targetPosition.z - targetNode.position.z) * step;
      }

      // Generate hints while orbiting
      npc.shootCooldown -= deltaTime;
      if (npc.shootCooldown <= 0) {
        npc.shootCooldown = 4 + Math.random() * 3;

        const hint = this.generateHint(targetNode);
        this.broadcast({
          type: 'hint',
          nodeId: targetNode.id,
          hint,
          fromNpcId: npc.id
        });
      }
    }
  }

  // No deltaTime: this only sets npc.velocity; updateNpcs() integrates it.
  private updateHostileNpc(npc: NpcState, players: PlayerState[]): void {
    if (players.length === 0) return;

    // Find nearest player
    let nearestPlayer: PlayerState | null = null;
    let nearestDist = Infinity;

    for (const player of players) {
      const dist = sphereDistance(npc.position, player.position);
      if (dist < nearestDist) {
        nearestDist = dist;
        nearestPlayer = player;
      }
    }

    if (!nearestPlayer) return;

    const dir = sphereDirection(npc.position, nearestPlayer.position);
    // Same per-wave escalation as solo (game/threat.ts).
    const threat = threatForWave(this.wave);
    const speed = 6 * threat.speedMul;

    // Use world-space velocity to avoid tangent-frame discontinuity at poles
    if (dir.dist > 0.01) {
      // Project direction into tangent plane (remove radial component)
      const pLen = Math.sqrt(npc.position.x ** 2 + npc.position.y ** 2 + npc.position.z ** 2);
      const nx = npc.position.x / pLen, ny = npc.position.y / pLen, nz = npc.position.z / pLen;
      let tdx = dir.dx, tdy = dir.dy, tdz = dir.dz;
      const radial = tdx * nx + tdy * ny + tdz * nz;
      tdx -= radial * nx; tdy -= radial * ny; tdz -= radial * nz;
      const tLen = Math.sqrt(tdx * tdx + tdy * tdy + tdz * tdz);

      if (tLen > 0.001) {
        const ux = tdx / tLen, uy = tdy / tLen, uz = tdz / tLen;

        if (dir.dist > 2.5) {
          // Chase: world-space tangent velocity
          npc.velocity.x = ux * speed;
          npc.velocity.y = uy * speed;
          npc.velocity.z = uz * speed;
        } else {
          // Circle: perpendicular to chase direction in tangent plane (cross normal with direction)
          npc.velocity.x = (ny * uz - nz * uy) * speed * 0.8;
          npc.velocity.y = (nz * ux - nx * uz) * speed * 0.8;
          npc.velocity.z = (nx * uy - ny * ux) * speed * 0.8;
        }

        // Face toward player using tangent-frame decomposition (only for rotation)
        const frame = getTangentFrame(npc.position);
        const localX = tdx * frame.east.x + tdy * frame.east.y + tdz * frame.east.z;
        const localY = tdx * frame.north.x + tdy * frame.north.y + tdz * frame.north.z;
        npc.rotation.z = Math.atan2(localX, -localY);
      }
    }

    // Shoot at player if in range
    if (nearestDist < threat.fireRange && npc.shootCooldown <= 0) {
      // Fire direction: 3D vector toward player
      const f = dir.dist > 0
        ? { x: dir.dx / dir.dist, y: dir.dy / dir.dist, z: dir.dz / dir.dist }
        : { x: 0, y: 0, z: 1 };
      // Fan the volley in the tangent plane: side = normal × forward.
      const pl = Math.hypot(npc.position.x, npc.position.y, npc.position.z) || 1;
      const nx = npc.position.x / pl, ny = npc.position.y / pl, nz = npc.position.z / pl;
      const sx = ny * f.z - nz * f.y, sy = nz * f.x - nx * f.z, sz = nx * f.y - ny * f.x;
      for (let k = 0; k < threat.volley; k++) {
        const off = threat.volley > 1 ? (k / (threat.volley - 1) - 0.5) * threat.spreadRad : 0;
        const c = Math.cos(off), s = Math.sin(off);
        this.createNpcLaser(npc.id, npc.position, { x: f.x * c + sx * s, y: f.y * c + sy * s, z: f.z * c + sz * s }, k, threat);
      }
      npc.shootCooldown = threat.shootInterval + 1 + Math.random() * 2;
    }
  }

  /**
   * Update laser positions and lifetime (move along direction, project to sphere)
   */
  private updateLasers(deltaTime: number): void {
    for (let i = this.lasers.length - 1; i >= 0; i--) {
      const laser = this.lasers[i];

      // Homing NPC shots bend toward the nearest living player.
      if (laser.homing && !this.players.has(laser.ownerId)) {
        let best: PlayerState | null = null, bd = 60;
        for (const p of this.players.values()) {
          if (p.health <= 0) continue;
          const d = sphereDistance(laser.position, p.position);
          if (d < bd) { bd = d; best = p; }
        }
        if (best && bd > 0.5) {
          const hd = sphereDirection(laser.position, best.position);
          if (hd.dist > 0.001) {
            const t = Math.min(1, laser.homing * deltaTime);
            laser.direction.x += (hd.dx / hd.dist - laser.direction.x) * t;
            laser.direction.y += (hd.dy / hd.dist - laser.direction.y) * t;
            laser.direction.z += (hd.dz / hd.dist - laser.direction.z) * t;
          }
        }
      }

      laser.position.x += laser.direction.x * laser.speed * deltaTime;
      laser.position.y += laser.direction.y * laser.speed * deltaTime;
      laser.position.z += laser.direction.z * laser.speed * deltaTime;

      // Project back to sphere surface
      projectToSphereM(laser.position);

      // Parallel-transport direction to stay tangent to sphere at new position.
      // This makes lasers travel along great circles instead of slowing down.
      const len = Math.sqrt(laser.position.x ** 2 + laser.position.y ** 2 + laser.position.z ** 2);
      if (len > 0.001) {
        const nx = laser.position.x / len, ny = laser.position.y / len, nz = laser.position.z / len;
        const dot = laser.direction.x * nx + laser.direction.y * ny + laser.direction.z * nz;
        laser.direction.x -= dot * nx;
        laser.direction.y -= dot * ny;
        laser.direction.z -= dot * nz;
        // Re-normalize direction
        const dLen = Math.sqrt(laser.direction.x ** 2 + laser.direction.y ** 2 + laser.direction.z ** 2);
        if (dLen > 0.001) {
          laser.direction.x /= dLen;
          laser.direction.y /= dLen;
          laser.direction.z /= dLen;
        }
      }

      laser.life -= deltaTime;

      if (laser.life <= 0) {
        this.lasers.splice(i, 1);
      }
    }
  }

  /**
   * Handle all collision detection (using chord distance on sphere)
   */
  private handleCollisions(): void {
    // Player vs Power-ups
    for (const player of this.players.values()) {
      if (player.health <= 0) continue;

      for (const powerUp of this.powerUps) {
        if (powerUp.collected) continue;

        const dist = sphereDistance(player.position, powerUp.position);
        if (dist < 1 + powerUp.radius) {
          this.collectPowerUp(player, powerUp);
        }
      }

      // Player vs Puzzle Nodes (angular proximity — player on surface, nodes inside)
      for (const node of this.puzzleNodes) {
        if (node.connected) continue;

        // Project node to surface, then check distance from player
        const surfaceNode = projectToSurfaceV(node.position);
        const dist = sphereDistance(player.position, surfaceNode);
        if (dist < 1 + node.radius + 20) {
          this.interactPuzzleNode(node);
        }
      }

      // Player vs hostile NPCs - deal damage, teleport away, grant invincibility
      for (const npc of this.npcs) {
        if (npc.destroyed || npc.converted || npc.conversionProgress > 0) continue;
        if (Date.now() < player.damageCooldownUntil) continue;

        const dist = sphereDistance(player.position, npc.position);
        if (dist < 1 + npc.radius + 0.5) {
          this.damagePlayer(player.id, 25);
          // Teleport player to a safe position away from all NPCs
          this.teleportPlayerToSafety(player);
          // 1-second invincibility
          player.damageCooldownUntil = Date.now() + 1000;
          break; // Only one NPC collision per frame
        }
      }
    }

    // Lasers vs targets
    for (let i = this.lasers.length - 1; i >= 0; i--) {
      const laser = this.lasers[i];
      let hit = false;

      // Player lasers vs NPCs → conversion
      if (this.players.has(laser.ownerId)) {
        for (const npc of this.npcs) {
          if (npc.destroyed || npc.converted || npc.conversionProgress > 0) continue;

          const dist = sphereDistance(laser.position, npc.position);
          if (dist < laser.radius + npc.radius + 1.0) {
            // Hull takes PLAYER_LASER_DAMAGE; conversion starts at zero, so
            // later waves' tougher hulls need more hits (wave 1 is one hit).
            npc.health -= PLAYER_LASER_DAMAGE;
            const owner = this.players.get(laser.ownerId);
            if (npc.health <= 0) {
              npc.health = 0;
              npc.conversionProgress = 0.01;
              if (owner) owner.score += 25;
            } else if (owner) owner.score += 5;
            hit = true;
            break;
          }
        }
      }

      // NPC lasers vs players
      if (!hit && !this.players.has(laser.ownerId)) {
        for (const player of this.players.values()) {
          if (player.health <= 0) continue;
          if (Date.now() < player.damageCooldownUntil) continue;

          const dist = sphereDistance(laser.position, player.position);
          if (dist < laser.radius + 1) {
            this.damagePlayer(player.id, laser.damage ?? 15);
            hit = true;
            break;
          }
        }
      }

      if (hit) {
        this.lasers.splice(i, 1);
      }
    }
  }

  /**
   * Respawn destroyed entities
   */
  private handleRespawns(): void {
    // Respawn asteroids
    const activeAsteroids = this.asteroids.filter(a => !a.destroyed);
    if (activeAsteroids.length < ASTEROID_COUNT * 0.8) {
      const toRespawn = ASTEROID_COUNT - activeAsteroids.length;
      for (let i = 0; i < Math.min(toRespawn, 5); i++) {
        const newAsteroid = respawnAsteroid();
        const destroyedIdx = this.asteroids.findIndex(a => a.destroyed);
        if (destroyedIdx >= 0) {
          this.asteroids[destroyedIdx] = newAsteroid;
        } else {
          this.asteroids.push(newAsteroid);
        }
      }
    }

    // Respawn power-ups
    const activePowerUps = this.powerUps.filter(p => !p.collected);
    if (activePowerUps.length < 50) {
      const newPowerUp = respawnPowerUp();
      const collectedIdx = this.powerUps.findIndex(p => p.collected);
      if (collectedIdx >= 0) {
        this.powerUps[collectedIdx] = newPowerUp;
      } else {
        this.powerUps.push(newPowerUp);
      }
    }

    // Respawn NPCs based on wave
    const activeNpcs = this.npcs.filter(n => !n.destroyed && !n.converted);
    const targetNpcCount = Math.max(1, 3 - this.players.size + this.wave);
    if (activeNpcs.length < targetNpcCount && this.players.size > 0) {
      // Spawn far from all players (off-screen)
      const playerArray = Array.from(this.players.values());
      const randomPlayer = playerArray[Math.floor(Math.random() * playerArray.length)];
      const newNpc = respawnNpc(randomPlayer.position);
      newNpc.health = newNpc.maxHealth = threatForWave(this.wave).health;

      const destroyedIdx = this.npcs.findIndex(n => n.destroyed);
      if (destroyedIdx >= 0) {
        this.npcs[destroyedIdx] = newNpc;
      } else {
        this.npcs.push(newNpc);
      }
    }
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') return;

    // A message can be the first thing to touch the DO after an eviction, so
    // recover before dispatching — otherwise this message is silently dropped.
    this.ensureSessions();

    try {
      const data = JSON.parse(message) as ClientMessage;
      await this.handleMessage(ws, data);
    } catch (e) {
      console.error('Failed to parse WebSocket message:', e);
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    // Recover first: without this, a close arriving after an eviction skipped
    // every cleanup path below.
    this.ensureSessions();
    const session = this.sessions.get(ws);

    if (!session) {
      // Still nothing — a socket that never sent 'join', or an attachment that
      // could not be read. Fall back to the socket count and let the idle alarm
      // reclaim the storage.
      if (this.state.getWebSockets().length === 0) {
        this.stopGameLoop();
        this.lastActivity = Date.now();
        await this.state.storage.put('lastActivity', this.lastActivity);
        await this.ensureAlarm();
      }
      return;
    }

    if (session) {
      this.sessions.delete(ws);

      // Remove from lobby players if in lobby phase
      if (this.phase === 'lobby') {
        this.lobbyPlayers.delete(session.id);
        this.broadcastLobbyState();
      }

      // If the game is in progress and the player was alive, kill them.
      // This ensures their score is finalized and the "all dead" check fires correctly.
      if (this.phase === 'playing') {
        const player = this.players.get(session.id);
        if (player && player.health > 0) {
          player.health = 0;
          this.logEvent('player-died', session.username, 'disconnected while alive');

          // Broadcast the death to remaining players
          this.broadcast({
            type: 'player-hit',
            playerId: session.id,
            damage: player.maxHealth,
            health: 0
          } as ServerMessage);

          // Check if all remaining connected players are now dead
          const allDead = this.getActivePlayers().every(p => p.health <= 0);
          if (allDead && this.sessions.size > 0) {
            if (this.allDeadSinceTick === 0) {
              this.allDeadSinceTick = this.tick;
              this.logEvent('all-eliminated', undefined, 'All crew eliminated');
            }
          }
        }
      }

      // Keep player state (for potential rejoin) but mark as disconnected
      // Don't remove from this.players to preserve state

      // Broadcast player left to all other players
      this.broadcast({
        type: 'player-left',
        playerId: session.id,
        playerCount: this.sessions.size
      } as ServerMessage);

      this.logEvent('player-left', session.username, `left the game`);

      if (this.sessions.size === 0) {
        // No players remain — fully clean up the room
        this.stopGameLoop();

        if (!this.roomEnded) {
          if (this.phase === 'playing' && this.players.size > 0) {
            // Game was in progress — archive it (stores final stats in lobby)
            await this.endRoom('All players left');
          } else {
            // Still in lobby phase or no players ever joined — just delete
            await this.notifyLobbyDelete();
          }
        }

        // Clear all persisted state so the DO can be garbage-collected
        // and won't resurrect as a stale room on next wake-up
        try { await this.state.storage.deleteAlarm(); } catch { /* already gone */ }
        await this.state.storage.deleteAll();
        this.players.clear();
        this.lobbyPlayers.clear();
      } else if (!this.roomEnded) {
        // Still players remaining — notify lobby of updated count
        this.notifyLobby();
      }
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  private async handleMessage(ws: WebSocket, data: ClientMessage): Promise<void> {
    // Reject all messages if room has ended
    if (this.roomEnded) {
      this.send(ws, {
        type: 'error',
        code: 'room-ended',
        message: 'This room has ended and is no longer available.'
      });
      try { ws.close(4004, 'room-ended'); } catch { /* already closed */ }
      return;
    }

    switch (data.type) {
      case 'join': {
        // `data.id` and `data.username` are ignored: they are only claims.
        const auth = (ws.deserializeAttachment() as { auth?: Ticket } | null)?.auth;
        if (!auth) break;
        const playerId = auth.id;
        const username = auth.username || 'Player';

        // Kick any existing session for the same player ID (prevents
        // the same Discord account from joining on multiple devices).
        for (const [existingWs, existingSession] of this.sessions) {
          if (existingSession.id === playerId && existingWs !== ws) {
            this.send(existingWs, {
              type: 'error',
              code: 'duplicate-session',
              message: 'You joined from another device. This session has been disconnected.'
            });
            try {
              existingWs.close(4009, 'duplicate-session');
            } catch {
              // Already closed
            }
            this.sessions.delete(existingWs);
          }
        }

        this.sessions.set(ws, {
          id: playerId,
          username,
          lastInput: null,
          lastPing: Date.now()
        });

        // Stamp identity onto the socket itself. This is what survives an
        // eviction — see restoreSessions().
        try {
          ws.serializeAttachment({ auth, id: playerId, username });
        } catch {
          // Attachment unavailable (older runtime); recovery degrades to the
          // pre-existing behaviour rather than breaking the join.
        }

        // If in lobby phase, add to lobby players and broadcast lobby state
        if (this.phase === 'lobby') {
          this.lobbyPlayers.set(playerId, {
            id: playerId,
            username,
            avatarUrl: auth.avatarUrl
          });

          // Set host if first player (in case configure wasn't called)
          if (!this.hostId) {
            this.hostId = playerId;
            this.state.storage.put('hostId', playerId);
          }

          // Send lobby state to the new player
          this.broadcastLobbyState();

          // Notify external lobby of updated player count
          this.notifyLobby();
          break;
        }

        // === Playing phase: full game join ===
        // Initialize world on first player
        this.initializeWorld();

        // Create or restore player state
        let player = this.players.get(playerId);
        if (!player) {
          player = createPlayerState(playerId, username);
          this.players.set(playerId, player);
        } else {
          // Restore player (rejoin)
          player.username = username;
          player.health = player.maxHealth; // Reset health on rejoin
        }

        // Store avatar URL if provided
        if (auth.avatarUrl) {
          player.avatarUrl = auth.avatarUrl;
        }

        // Start game loop if first player
        if (this.sessions.size === 1) {
          this.startGameLoop();
        }

        // Send full world state to the new player
        // Only include players with active sessions to avoid ghost duplicates
        const activePlayers = this.getActivePlayers();
        const worldState: WorldState = {
          tick: this.tick,
          players: activePlayers,
          asteroids: this.asteroids,
          npcs: this.npcs,
          lasers: this.lasers,
          puzzleNodes: this.puzzleNodes,
          powerUps: this.powerUps,
          puzzleProgress: this.puzzleProgress,
          puzzleSolved: this.puzzleSolved,
          wave: this.wave
        };

        this.send(ws, {
          type: 'welcome',
          playerId,
          roomCode: this.roomCode,
          state: worldState
        });

        // Broadcast new player to all others
        this.broadcast({
          type: 'player-joined',
          player,
          playerCount: this.sessions.size
        }, ws);

        this.logEvent('player-joined', username, `joined the crew`);

        // Notify lobby of updated player count
        this.notifyLobby();
        // Transition save: a new player is part of the world worth restoring.
        this.lastActivity = Date.now();
        void this.saveState();
        break;
      }

      case 'set-privacy': {
        const session = this.sessions.get(ws);
        if (!session || session.id !== this.hostId) break; // Only host can change
        if (this.phase !== 'lobby') break; // Only in lobby phase

        this.isPrivate = data.isPrivate;
        this.state.storage.put('isPrivate', data.isPrivate);

        // Broadcast updated lobby state
        this.broadcastLobbyState();

        // Notify external lobby (so public rooms appear/disappear)
        this.notifyLobby();
        break;
      }

      case 'start-game': {
        const session = this.sessions.get(ws);
        if (!session || session.id !== this.hostId) break; // Only host can start
        if (this.phase !== 'lobby') break; // Only from lobby phase

        // Transition to playing phase
        this.phase = 'playing';
        this.state.storage.put('phase', 'playing');
        this.lastActivity = Date.now();

        // Initialize world (which persists it — a phase-change transition save)
        this.initializeWorld();

        // Create player states for all lobby players
        for (const [pid, lobbyPlayer] of this.lobbyPlayers) {
          let player = this.players.get(pid);
          if (!player) {
            player = createPlayerState(pid, lobbyPlayer.username);
            this.players.set(pid, player);
          }
          if (lobbyPlayer.avatarUrl) {
            player.avatarUrl = lobbyPlayer.avatarUrl;
          }
        }

        // Start game loop
        this.startGameLoop();

        // Send game-started to all clients
        this.broadcast({ type: 'game-started' } as ServerMessage);

        // Send welcome with full world state to each player
        const allPlayers = this.getActivePlayers();
        for (const [clientWs, clientSession] of this.sessions) {
          const ws2: WorldState = {
            tick: this.tick,
            players: allPlayers,
            asteroids: this.asteroids,
            npcs: this.npcs,
            lasers: this.lasers,
            puzzleNodes: this.puzzleNodes,
            powerUps: this.powerUps,
            puzzleProgress: this.puzzleProgress,
            puzzleSolved: this.puzzleSolved,
            wave: this.wave
          };

          this.send(clientWs, {
            type: 'welcome',
            playerId: clientSession.id,
            roomCode: this.roomCode,
            state: ws2
          });
        }

        this.logEvent('game-started', this.hostId, 'host started the game');

        // Clear lobby players (they're now in this.players)
        this.lobbyPlayers.clear();

        // Notify external lobby of updated state
        this.notifyLobby();
        break;
      }

      case 'input': {
        const session = this.sessions.get(ws);
        if (session) {
          session.lastInput = data;
          session.lastPing = Date.now();
        }
        break;
      }

      case 'fire': {
        const session = this.sessions.get(ws);
        if (!session) return;

        const player = this.players.get(session.id);
        if (!player || player.health <= 0 || player.shootCooldown > 0) return;

        // Use the world-space fire direction sent by the client.
        // The client computes this using its parallel-transported frame,
        // which avoids the geographic-frame mismatch that causes direction
        // to depend on position on the sphere.
        let direction: Vector3;
        if (data.dirX !== undefined && data.dirY !== undefined && data.dirZ !== undefined) {
          const dLen = Math.sqrt(data.dirX * data.dirX + data.dirY * data.dirY + data.dirZ * data.dirZ);
          if (dLen > 0.001) {
            direction = { x: data.dirX / dLen, y: data.dirY / dLen, z: data.dirZ / dLen };
          } else {
            // Fallback: geographic frame
            const frame = getTangentFrame(player.position);
            direction = { x: frame.north.x, y: frame.north.y, z: frame.north.z };
          }
        } else {
          // Legacy client without direction fields
          const frame = getTangentFrame(player.position);
          const angle = player.rotation.z;
          const sinA = Math.sin(angle);
          const cosA = Math.cos(angle);
          direction = {
            x: -sinA * frame.east.x + cosA * frame.north.x,
            y: -sinA * frame.east.y + cosA * frame.north.y,
            z: -sinA * frame.east.z + cosA * frame.north.z
          };
        }

        this.createLaser(player.id, player.position, direction);
        player.shootCooldown = 0.15; // Match solo SHOOT_COOLDOWN
        break;
      }

      case 'interact': {
        // Deliberately does nothing, for both target types. The official client
        // no longer sends this message at all; the case is kept so the two holes
        // it opened are not reintroduced by wiring it back up.
        //
        // 'puzzle-node' wrote `node.position = data.position` verbatim — no
        // range check, no step clamp, no rate limit — so any client could place
        // every node on its vertex from anywhere on the sphere and walk the room
        // through all six waves. Alignment belongs to the tick loop, which lerps
        // only nodes a player is genuinely near (see interactPuzzleNode).
        //
        // 'npc' called convertNpc() on any NPC by id, skipping the laser hit and
        // the ~0.5s conversionProgress ramp that updateNpcs() runs. Converted
        // NPCs push puzzle nodes, so that was a puzzle exploit as much as a
        // scoring one. Conversion starts from a laser collision and nowhere else.
        //
        // Clients still predict both locally and are corrected by the next state
        // broadcast.
        break;
      }

      case 'chat': {
        const session = this.sessions.get(ws);
        if (!session) return;

        this.broadcast({
          type: 'chat-broadcast',
          sender: session.username,
          senderId: session.id,
          text: data.text,
          timestamp: Date.now()
        });
        break;
      }

      case 'respawn-request': {
        const session = this.sessions.get(ws);
        if (!session) return;

        const player = this.players.get(session.id);
        if (!player || player.health > 0) return; // Not dead, ignore

        // Only allow rejoin if at least one other player is alive
        const otherAlive = this.getActivePlayers().some(p => p.id !== session.id && p.health > 0);
        if (!otherAlive) return; // Can't rejoin a doomed room

        // Respawn the player
        player.health = player.maxHealth;
        player.score = 0;
        player.position = { x: 0, y: 0, z: SPHERE_RADIUS };
        player.velocity = { x: 0, y: 0, z: 0 };

        this.broadcast({
          type: 'player-respawn',
          player
        });
        break;
      }
    }
  }

  // ==========================================
  // Helper Methods
  // ==========================================

  private createLaser(ownerId: string, position: Vector3, direction: Vector3): void {
    const laser: LaserState = {
      id: `laser_${this.tick}_${ownerId}`,
      ownerId,
      position: { ...position },
      direction,
      speed: 60,
      life: 2,
      radius: 0.3
    };
    this.lasers.push(laser);
  }

  private createNpcLaser(ownerId: string, position: Vector3, direction: Vector3, k = 0, threat = threatForWave(this.wave)): void {
    const laser: LaserState = {
      id: `laser_${this.tick}_${ownerId}_${k}`,
      ownerId,
      position: { ...position },
      direction,
      speed: 30 * threat.laserSpeedMul,
      life: 1.4,
      radius: 0.2,
      damage: threat.damage,
      homing: threat.homing || undefined
    };
    this.lasers.push(laser);
  }

  private damagePlayer(playerId: string, damage: number): void {
    const player = this.players.get(playerId);
    if (!player) return;
    if (Date.now() < player.damageCooldownUntil) return;

    player.health = Math.max(0, player.health - damage);

    this.broadcast({
      type: 'player-hit',
      playerId,
      damage,
      health: player.health
    });

    if (player.health <= 0) {
      this.logEvent('player-died', player.username, `eliminated (took ${damage} damage)`);

      // Check if all active (connected) players are now dead
      const allDead = this.getActivePlayers().every(p => p.health <= 0);

      if (allDead && this.sessions.size > 0) {
        // Mark the tick when all players died; endRoom will fire after a delay
        // checked in gameTick via checkAllDead()
        if (this.allDeadSinceTick === 0) {
          this.allDeadSinceTick = this.tick;
          this.logEvent('all-eliminated', undefined, 'All crew eliminated');
        }
      } else {
        // Other players still alive — send room stats so dead player sees death screen
        // Player can manually request respawn via 'respawn-request' message
        this.sendRoomStatsToPlayer(playerId);
      }
    }
  }

  /** Teleport player a short distance away from NPCs */
  private teleportPlayerToSafety(player: PlayerState): void {
    // Generate candidates near the player (10-20 units away)
    let bestPos = this.randomSpherePositionNear(player.position, 10, 20);
    for (let attempt = 0; attempt < 10; attempt++) {
      const candidate = this.randomSpherePositionNear(player.position, 10, 20);
      const tooClose = this.npcs.some(
        (n) => !n.destroyed && sphereDistance(candidate, n.position) < 8
      );
      if (!tooClose) {
        bestPos = candidate;
        break;
      }
    }
    player.position = bestPos;
    player.velocity = { x: 0, y: 0, z: 0 };
  }

  /** Generate a random position on the sphere near a given point */
  private randomSpherePositionNear(center: Vector3, minDist: number, maxDist: number): Vector3 {
    const { east, north } = getTangentFrame(center);
    const angle = Math.random() * Math.PI * 2;
    const dist = minDist + Math.random() * (maxDist - minDist);
    const pos = {
      x: center.x + east.x * Math.cos(angle) * dist + north.x * Math.sin(angle) * dist,
      y: center.y + east.y * Math.cos(angle) * dist + north.y * Math.sin(angle) * dist,
      z: center.z + east.z * Math.cos(angle) * dist + north.z * Math.sin(angle) * dist
    };
    projectToSphereM(pos);
    return pos;
  }

  private collectPowerUp(player: PlayerState, powerUp: PowerUpState): void {
    powerUp.collected = true;

    switch (powerUp.type) {
      case 'health':
        player.health = Math.min(player.maxHealth, player.health + 25);
        break;
      case 'speed':
        // Expiry is a timestamp on the (persisted) player, not a setTimeout.
        // A timer lives in DO memory while `speed` is written to storage, so an
        // eviction inside the window left the boost on permanently.
        player.speed = BOOSTED_PLAYER_SPEED;
        player.speedBoostUntil = Date.now() + SPEED_BOOST_MS;
        break;
      case 'shield':
        player.health = Math.min(player.maxHealth + 50, player.health + 50);
        break;
      case 'multishot':
        // Handled client-side for visual effects
        break;
    }

    this.broadcast({
      type: 'power-up-collected',
      powerUpId: powerUp.id,
      playerId: player.id,
      powerUpType: powerUp.type
    });

    this.logEvent('power-up', player.username, `collected ${powerUp.type}`);
  }

  private interactPuzzleNode(node: PuzzleNodeState): void {
    const dx = node.targetPosition.x - node.position.x;
    const dy = node.targetPosition.y - node.position.y;
    const dz = node.targetPosition.z - node.position.z;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

    // Lerp toward target (inside sphere, no surface projection)
    node.position.x += dx * NODE_ALIGN_RATE;
    node.position.y += dy * NODE_ALIGN_RATE;
    node.position.z += dz * NODE_ALIGN_RATE;

    if (dist < NODE_CONNECT_DIST) {
      node.position = { ...node.targetPosition };
      node.connected = true;
      this.checkPuzzleProgress();
    }
  }

  // convertNpc() was removed along with the 'interact' handler that was its only
  // caller. It duplicated, in full, the completion branch of the conversion ramp
  // in updateNpcs() — but skipped the ramp, so it converted instantly. A laser
  // collision setting conversionProgress is now the single way an NPC turns.

  /** Reassign a converted NPC to the nearest unconnected puzzle node */
  private reassignConvertedNpc(npc: NpcState): void {
    npc.targetNodeId = this.findBestNodeForNpc(npc);
  }

  /** Find the nearest unconnected puzzle node for a converted NPC.
   *  Prefers nodes not already targeted by other converted NPCs,
   *  but only if the untargeted node is within 1.5x the distance of the absolute nearest.
   *  Uses surface-projected chord distance for accurate travel distance. */
  private findBestNodeForNpc(npc: NpcState): string | null {
    // Collect node IDs already targeted by other converted NPCs
    const takenIds = new Set<string>();
    for (const other of this.npcs) {
      if (other === npc || other.destroyed || !other.converted) continue;
      if (other.targetNodeId) takenIds.add(other.targetNodeId);
    }

    let bestUntargeted: PuzzleNodeState | null = null;
    let bestUntargetedDist = Infinity;
    let bestOverall: PuzzleNodeState | null = null;
    let bestOverallDist = Infinity;

    // NPC is on sphere surface — project each node to surface and measure chord distance
    const npcLen = Math.sqrt(npc.position.x * npc.position.x + npc.position.y * npc.position.y + npc.position.z * npc.position.z);
    if (npcLen < 0.001) return null;

    for (const node of this.puzzleNodes) {
      if (node.connected) continue;

      const nodeLen = Math.sqrt(node.position.x * node.position.x + node.position.y * node.position.y + node.position.z * node.position.z);
      if (nodeLen < 0.001) continue;
      const scale = npcLen / nodeLen;
      const px = node.position.x * scale;
      const py = node.position.y * scale;
      const pz = node.position.z * scale;

      const dx = npc.position.x - px;
      const dy = npc.position.y - py;
      const dz = npc.position.z - pz;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

      // Track absolute nearest
      if (dist < bestOverallDist) {
        bestOverallDist = dist;
        bestOverall = node;
      }

      // Track nearest untargeted
      if (!takenIds.has(node.id) && dist < bestUntargetedDist) {
        bestUntargetedDist = dist;
        bestUntargeted = node;
      }
    }

    // Always prefer an untargeted node — each NPC should service a different node.
    // Only fall back to a targeted (shared) node if every unconnected node is already claimed.
    if (bestUntargeted) {
      return bestUntargeted.id;
    }
    return bestOverall?.id || null;
  }

  private checkPuzzleProgress(): void {
    // Check progress for the current wave only
    const waveNodes = this.puzzleNodes.filter(n => n.wave === this.wave);
    const waveConnected = waveNodes.filter(n => n.connected).length;
    const totalConnected = this.puzzleNodes.filter(n => n.connected).length;

    if (waveNodes.length > 0) {
      this.puzzleProgress = (waveConnected / waveNodes.length) * 100;
    } else {
      this.puzzleProgress = 100;
    }

    // Check if current wave is fully solved
    const waveSolved = waveNodes.length > 0 && waveNodes.every(n => n.connected);

    if (waveSolved) {
      if (this.wave < E8_TOTAL_WAVES) {
        // Advance to next wave — regenerate puzzle nodes
        this.wave++;
        this.puzzleNodes = generatePuzzleNodes(this.wave);
        this.puzzleProgress = 0;
        const nextCount = this.puzzleNodes.filter(n => n.wave === this.wave).length;
        this.logEvent('wave-advance', undefined, `Wave ${this.wave} reached — ${nextCount} vertices to align`);
      } else {
        // All E8 waves complete
        this.puzzleSolved = true;
        this.logEvent('puzzle-complete', undefined, 'E8 LATTICE COMPLETE — 240 vertices aligned!');
      }
      // Transition save: the wave/solve state is the progress worth keeping,
      // and this is far rarer than the old every-5-seconds write.
      this.lastActivity = Date.now();
      void this.saveState();
    } else if (totalConnected > 0 && totalConnected % 3 === 0) {
      this.logEvent('puzzle-progress', undefined, `${waveConnected}/${waveNodes.length} wave-${this.wave} nodes aligned (${Math.round(this.puzzleProgress)}%)`);
    }
  }

  private broadcastState(): void {
    // Send per-player state with only nearby entities to reduce bandwidth
    const activePlayers = this.getActivePlayers();
    const ENTITY_SYNC_RADIUS = 100; // Only sync entities within this distance

    for (const [ws, session] of this.sessions) {
      const player = this.players.get(session.id);
      if (!player) continue;

      const stateMsg: ServerMessage = {
        type: 'state',
        tick: this.tick,
        players: activePlayers,
        lasers: this.lasers.filter(l =>
          sphereDistance(l.position, player.position) < ENTITY_SYNC_RADIUS
        ),
        // Send entity snapshots every 3 ticks (~100ms) — only nearby ones
        ...(this.tick % 3 === 0 && {
          asteroids: this.asteroids.filter(a =>
            !a.destroyed && sphereDistance(a.position, player.position) < ENTITY_SYNC_RADIUS
          ),
          npcs: this.npcs.filter(n =>
            !n.destroyed && (n.converted || sphereDistance(n.position, player.position) < ENTITY_SYNC_RADIUS)
          ),
          powerUps: this.powerUps.filter(p =>
            !p.collected && sphereDistance(p.position, player.position) < ENTITY_SYNC_RADIUS
          ),
          puzzleNodes: this.puzzleNodes
        }),
        puzzleProgress: this.puzzleProgress,
        puzzleSolved: this.puzzleSolved,
        wave: this.wave
      };

      this.send(ws, stateMsg);
    }
  }

  /**
   * Build a room-stats payload for dead players / spectators.
   */
  private buildRoomStats(): ServerMessage {
    const activePlayers = this.getActivePlayers();
    const aliveCount = activePlayers.filter(p => p.health > 0).length;
    return {
      type: 'room-stats',
      playerCount: this.sessions.size,
      aliveCount,
      players: activePlayers.map(p => ({
        id: p.id,
        username: p.username,
        score: p.score,
        health: p.health,
        maxHealth: p.maxHealth
      })),
      wave: this.wave,
      puzzleProgress: this.puzzleProgress,
      puzzleSolved: this.puzzleSolved,
      canRejoin: aliveCount > 0
    } as ServerMessage;
  }

  /**
   * Send room stats to a specific player (e.g. when they just died).
   */
  private sendRoomStatsToPlayer(playerId: string): void {
    for (const [ws, session] of this.sessions) {
      if (session.id === playerId) {
        this.send(ws, this.buildRoomStats());
        break;
      }
    }
  }

  /**
   * Broadcast room stats to all dead (connected) players so they see
   * real-time updates on the death screen.
   */
  private broadcastRoomStats(): void {
    const stats = this.buildRoomStats();
    for (const [ws, session] of this.sessions) {
      const player = this.players.get(session.id);
      if (player && player.health <= 0) {
        this.send(ws, stats);
      }
    }
  }

  /**
   * Persist the world. Called on meaningful transitions rather than on a short
   * timer — see SAVE_INTERVAL_TICKS. Carries `lastActivity` along so the idle
   * alarm has a fresh baseline without a write of its own.
   */
  private async saveState(): Promise<void> {
    await this.state.storage.put('lastActivity', this.lastActivity);

    const state: StoredState = {
      asteroids: this.asteroids,
      npcs: this.npcs,
      puzzleNodes: this.puzzleNodes,
      powerUps: this.powerUps,
      players: Array.from(this.players.values()),
      puzzleProgress: this.puzzleProgress,
      puzzleSolved: this.puzzleSolved,
      wave: this.wave,
      tick: this.tick
    };

    await this.state.storage.put('worldState', state);
  }

  // ==========================================
  // Event log
  // ==========================================

  /** Record a timestamped event for the post-game log */
  private logEvent(event: string, actor?: string, detail?: string): void {
    this.eventLog.push({
      time: Date.now(),
      event,
      actor,
      detail
    });
  }

  /**
   * End the room gracefully: stop simulation, broadcast the full event log
   * and final stats to all connected clients. The room stays alive so
   * clients can review the log at their leisure.
   */
  private async endRoom(reason: string): Promise<void> {
    if (this.roomEnded) return;
    this.roomEnded = true;
    this.stopGameLoop();

    this.logEvent('room-ended', undefined, reason);

    const duration = this.roomStartTime > 0
      ? Math.round((Date.now() - this.roomStartTime) / 1000)
      : 0;

    const playerList = Array.from(this.players.values()).map(p => ({
      id: p.id,
      username: p.username,
      score: p.score
    }));

    // Build the room-ended payload
    const msg: ServerMessage = {
      type: 'room-ended',
      reason,
      duration,
      finalWave: this.wave,
      finalPuzzleProgress: this.puzzleProgress,
      players: playerList,
      eventLog: this.eventLog
    };

    this.broadcast(msg);

    // Archive the room in the lobby (instead of deleting)
    await this.notifyLobbyArchive(duration, playerList);

    // Persist ended flag so restoration doesn't revive the room
    this.state.storage.put('roomEnded', true);
  }

  /**
   * Periodic check: if all active players are dead for ~2 seconds (40 ticks),
   * end the room. This is a robust fallback that doesn't rely on setTimeout.
   */
  private checkAllDead(): void {
    if (this.roomEnded || this.sessions.size === 0) return;

    const activePlayers = this.getActivePlayers();
    if (activePlayers.length === 0) return;

    const allDead = activePlayers.every(p => p.health <= 0);

    if (allDead) {
      if (this.allDeadSinceTick === 0) {
        // First detection — start the countdown
        this.allDeadSinceTick = this.tick;
        this.logEvent('all-eliminated', undefined, 'All crew eliminated');
      } else if (this.tick - this.allDeadSinceTick >= 40) {
        // ~2 seconds have passed since all players died
        this.endRoom('All players eliminated');
      }
    } else {
      // Someone is alive (e.g. respawned) — reset the counter
      this.allDeadSinceTick = 0;
    }
  }

  /**
   * Terminate the room: broadcast game-over, close all connections,
   * notify lobby, and clear storage.
   */
  // terminateRoom() was removed: it had no callers. The live path is the
  // '/terminate' route above, which the rooms API calls when it reaps a stale
  // room. The two had drifted — the dead copy broadcast a typed
  // 'room-terminated' message the live one does not send, and neither cancelled
  // the alarm. Keeping one path rather than a decorative second.


  /**
   * Notify the GameLobby Durable Object to delete this room.
   * Returns a promise so callers can await when cleanup ordering matters.
   */
  private async notifyLobbyDelete(): Promise<void> {
    const lobbyBinding = this.env.GAME_LOBBY as DurableObjectNamespace | undefined;
    if (!lobbyBinding) return;

    try {
      const lobbyId = lobbyBinding.idFromName('global');
      const lobby = lobbyBinding.get(lobbyId);

      await lobby.fetch(await internalRequest('/room-update', this.env.SESSION_SECRET, { action: 'delete', roomId: this.roomCode })).catch(() => { /* best-effort */ });
    } catch {
      // Lobby binding unavailable — ignore
    }
  }

  /**
   * Notify the GameLobby to archive this room (move from active to past games).
   * Returns a promise so callers can await when cleanup ordering matters.
   */
  private async notifyLobbyArchive(
    duration: number,
    playerList: Array<{ id: string; username: string; score: number; }>
  ): Promise<void> {
    const lobbyBinding = this.env.GAME_LOBBY as DurableObjectNamespace | undefined;
    if (!lobbyBinding) return;

    try {
      const lobbyId = lobbyBinding.idFromName('global');
      const lobby = lobbyBinding.get(lobbyId);

      await lobby.fetch(await internalRequest('/room-update', this.env.SESSION_SECRET, {
          action: 'archive',
          archivedRoom: {
            id: this.roomCode,
            name: this.roomCode,
            endedAt: Date.now(),
            duration,
            finalWave: this.wave,
            finalPuzzleProgress: this.puzzleProgress,
            players: playerList,
            playerIds: playerList.map(p => p.id),
            eventLog: this.eventLog
          }
        })).catch(() => { /* best-effort */ });
    } catch {
      // Lobby binding unavailable — ignore
    }
  }

  /**
   * Notify the GameLobby Durable Object of this room's current state,
   * so lobby clients receive instant updates.
   */
  private notifyLobby(): void {
    const lobbyBinding = this.env.GAME_LOBBY as DurableObjectNamespace | undefined;
    if (!lobbyBinding) return;

    try {
      const lobbyId = lobbyBinding.idFromName('global');
      const lobby = lobbyBinding.get(lobbyId);

      const roomInfo = {
        id: this.roomCode,
        name: this.roomCode, // Will be enriched by the rooms API
        playerCount: this.phase === 'lobby' ? this.lobbyPlayers.size : this.sessions.size,
        createdAt: 0,
        createdBy: '',
        puzzleProgress: this.puzzleProgress,
        wave: this.wave,
        isPrivate: this.isPrivate,
        phase: this.phase
      };

      // Fire-and-forget — don't await in the hot path
      internalRequest('/room-update', this.env.SESSION_SECRET, { action: 'upsert', room: roomInfo }).then((r) => lobby.fetch(r)).catch(() => { /* best-effort */ });
    } catch {
      // Lobby binding unavailable — ignore
    }
  }

  // ==========================================
  // Utility Methods
  // ==========================================

  private generateHint(node: PuzzleNodeState): string {
    const hints = [
      () => {
        const dx = node.targetPosition.x - node.position.x;
        const dy = node.targetPosition.y - node.position.y;
        const dz = node.targetPosition.z - node.position.z;
        const ax = Math.abs(dx), ay = Math.abs(dy), az = Math.abs(dz);
        let dir: string;
        if (ax >= ay && ax >= az) dir = dx > 0 ? 'starboard' : 'port';
        else if (ay >= az) dir = dy > 0 ? 'skyward' : 'coreward';
        else dir = dz > 0 ? 'forward' : 'aft';
        return `Data suggests node should shift ${dir}...`;
      },
      () => {
        const dx = node.targetPosition.x - node.position.x;
        const dy = node.targetPosition.y - node.position.y;
        const dz = node.targetPosition.z - node.position.z;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (dist < 10) return 'Node alignment nearly complete!';
        if (dist < 20) return 'Node getting closer to target...';
        return 'Node requires significant repositioning...';
      },
      () => {
        // Current wave only. Counting every node folded in the past waves, which
        // are generated already-connected — at wave 3 that reported "48/84
        // aligned" while the actual objective was 0/36. The client's equivalent
        // in game/puzzle.ts has always been wave-scoped.
        const waveNodes = this.puzzleNodes.filter(n => n.wave === this.wave);
        const connected = waveNodes.filter(n => n.connected).length;
        return `${connected}/${waveNodes.length} nodes aligned. Structure emerging...`;
      },
      () => {
        const dx = node.targetPosition.x - node.position.x;
        const dy = node.targetPosition.y - node.position.y;
        const dz = node.targetPosition.z - node.position.z;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        const pct = Math.max(0, 100 - (dist / 2));
        return `Alignment: ${pct.toFixed(0)}% — vector correction needed`;
      },
      () => {
        return node.connected
          ? 'This node is locked in place. Well done!'
          : 'Approaching node will enable alignment...';
      },
      () => {
        const dx = node.targetPosition.x - node.position.x;
        const dy = node.targetPosition.y - node.position.y;
        const dz = node.targetPosition.z - node.position.z;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        return `Distance to target: ${dist.toFixed(1)} units`;
      },
      () => 'Detecting geometric resonance... icosahedral symmetry?',
      () => {
        const nearbyNodes = this.puzzleNodes.filter(n => {
          if (n.id === node.id) return false;
          const dx = node.targetPosition.x - n.targetPosition.x;
          const dy = node.targetPosition.y - n.targetPosition.y;
          const dz = node.targetPosition.z - n.targetPosition.z;
          return Math.sqrt(dx * dx + dy * dy + dz * dz) < 100;
        });
        return `This node connects to ${nearbyNodes.length} others in the structure`;
      }
    ];

    return hints[Math.floor(Math.random() * hints.length)]();
  }

  /**
   * Get only players with active WebSocket sessions.
   * This prevents ghost duplicates from stored players whose sessions ended.
   */
  private getActivePlayers(): PlayerState[] {
    const activeIds = new Set<string>();
    for (const session of this.sessions.values()) {
      activeIds.add(session.id);
    }
    return Array.from(this.players.values()).filter(p => activeIds.has(p.id));
  }

  private send(ws: WebSocket, message: ServerMessage): void {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // WebSocket might be closed
    }
  }

  private broadcast(message: ServerMessage, exclude?: WebSocket): void {
    const msg = JSON.stringify(message);
    for (const ws of this.state.getWebSockets()) {
      if (ws !== exclude) {
        try {
          ws.send(msg);
        } catch {
          // WebSocket might be closed, ignore
        }
      }
    }
  }

  /**
   * Broadcast current lobby state (player list, privacy, host) to all connected clients.
   */
  private broadcastLobbyState(): void {
    const msg: ServerMessage = {
      type: 'lobby-state',
      roomCode: this.roomCode,
      hostId: this.hostId,
      isPrivate: this.isPrivate,
      players: Array.from(this.lobbyPlayers.values())
    };
    this.broadcast(msg);
  }
}
