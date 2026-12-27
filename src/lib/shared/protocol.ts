/**
 * Shared protocol types for client-server communication
 * Used by both Cloudflare Workers (server) and browser (client)
 */

// ============================================
// Shared Entity Types (no THREE.js dependency)
// ============================================

export interface Vector3 {
  x: number;
  y: number;
  z: number;
}

export interface Euler3 {
  x: number;
  y: number;
  z: number;
}

export interface PlayerState {
  id: string;
  username: string;
  /** Full Discord avatar URL (e.g. https://cdn.discordapp.com/avatars/…) */
  avatarUrl?: string;
  position: Vector3;
  velocity: Vector3;
  rotation: Euler3;
  health: number;
  maxHealth: number;
  score: number;
  speed: number;
  shootCooldown: number;
  /** Timestamp (ms) until which the player is invincible after taking damage */
  damageCooldownUntil: number;
  /** Timestamp (ms) until which the speed power-up applies. 0 = no boost.
   *  Persisted rather than held in a timer so it survives a DO eviction. */
  speedBoostUntil?: number;
  /** The input sequence number the server last processed for this player.
   *  Used by the owning client for server reconciliation. */
  lastProcessedInput: number;
}

export interface AsteroidState {
  id: string;
  position: Vector3;
  velocity: Vector3;
  rotation: Euler3;
  rotationSpeed: Vector3;
  radius: number;
  health: number;
  maxHealth: number;
  destroyed: boolean;
}

export interface NpcState {
  id: string;
  position: Vector3;
  velocity: Vector3;
  rotation: Euler3;
  radius: number;
  health: number;
  maxHealth: number;
  shootCooldown: number;
  destroyed: boolean;
  converted: boolean;
  conversionProgress: number;
  targetNodeId: string | null;
  orbitAngle: number;
  orbitDistance: number;
}

export interface LaserState {
  id: string;
  ownerId: string;
  position: Vector3;
  direction: Vector3;
  speed: number;
  life: number;
  radius: number;
  /** Damage on hit (NPC shots; default 15). Scales with wave. */
  damage?: number;
  /** Turn rate (rad/s) toward the nearest player; 0/absent = straight. */
  homing?: number;
}

export interface PuzzleNodeState {
  id: string;
  position: Vector3;
  targetPosition: Vector3;
  radius: number;
  connected: boolean;
  color: string;
  /** Which wave this node belongs to (1-based) */
  wave: number;
  /** Index into the E8 root array (for edge lookup) */
  e8Index: number;
}

export type PowerUpType = 'health' | 'speed' | 'multishot' | 'shield';

export interface PowerUpState {
  id: string;
  position: Vector3;
  type: PowerUpType;
  radius: number;
  collected: boolean;
}

// ============================================
// Room & World State
// ============================================

export type RoomPhase = 'lobby' | 'playing' | 'ended';

export interface RoomMetadata {
  code: string;
  name: string;
  createdAt: number;
  createdBy: string;
  isPrivate: boolean;
  maxPlayers: number;
  phase: RoomPhase;
}

export interface WorldState {
  tick: number;
  players: PlayerState[];
  asteroids: AsteroidState[];
  npcs: NpcState[];
  lasers: LaserState[];
  puzzleNodes: PuzzleNodeState[];
  powerUps: PowerUpState[];
  puzzleProgress: number;
  puzzleSolved: boolean;
  wave: number;
  bounds?: Vector3; // @deprecated - sphere world has no bounds
}

// ============================================
// Client -> Server Messages
// ============================================

export interface JoinMessage {
  type: 'join';
  id: string;
  username: string;
  avatarUrl?: string;
  roomCode?: string;
}

export interface InputMessage {
  type: 'input';
  tick: number;
  thrust: boolean;
  // No `brake`. It never braked — it was the held-Shift sprint, a flat 1.8x
  // speed multiplier the client asked the server to apply to itself. The sprint
  // is gone; anything still sending the field is ignored.
  rotateX: number;
  rotateY: number;
  rotateZ: number;
  /** World-space velocity vector computed by the client using its local frame.
   *  The server applies this directly instead of re-interpreting moveX/moveY
   *  through a potentially different tangent frame. */
  velX: number;
  velY: number;
  velZ: number;
}

export interface FireMessage {
  type: 'fire';
  tick: number;
  /** World-space fire direction computed by the client using its local (parallel-transported) frame.
   *  The server applies this directly, avoiding geographic-frame mismatch. */
  dirX: number;
  dirY: number;
  dirZ: number;
}

export interface InteractMessage {
  type: 'interact';
  targetId: string;
  targetType: 'puzzle-node' | 'npc' | 'power-up';
  action: 'move' | 'connect' | 'convert';
  position?: Vector3;
}

export interface ChatMessage {
  type: 'chat';
  text: string;
}

export interface RespawnRequestMessage {
  type: 'respawn-request';
}

/** Host toggles room privacy (lobby phase only) */
export interface SetPrivacyMessage {
  type: 'set-privacy';
  isPrivate: boolean;
}

/** Host starts the game (lobby phase only) */
export interface StartGameMessage {
  type: 'start-game';
}

export type ClientMessage =
  | JoinMessage
  | InputMessage
  | FireMessage
  | InteractMessage
  | ChatMessage
  | RespawnRequestMessage
  | SetPrivacyMessage
  | StartGameMessage;

// ============================================
// Server -> Client Messages
// ============================================

export interface WelcomeMessage {
  type: 'welcome';
  playerId: string;
  roomCode: string;
  state: WorldState;
}

export interface StateMessage {
  type: 'state';
  tick: number;
  players: PlayerState[];
  asteroids?: AsteroidState[];
  npcs?: NpcState[];
  lasers: LaserState[];
  powerUps?: PowerUpState[];
  puzzleNodes?: PuzzleNodeState[];
  puzzleProgress: number;
  puzzleSolved: boolean;
  wave: number;
}

export interface PlayerJoinedMessage {
  type: 'player-joined';
  player: PlayerState;
  playerCount: number;
}

export interface PlayerLeftMessage {
  type: 'player-left';
  playerId: string;
  playerCount: number;
}

export interface EntityDestroyedMessage {
  type: 'entity-destroyed';
  entityType: 'asteroid' | 'npc' | 'power-up';
  entityId: string;
  destroyedBy?: string;
  position: Vector3;
}

export interface PlayerHitMessage {
  type: 'player-hit';
  playerId: string;
  damage: number;
  health: number;
  attackerId?: string;
}

export interface PlayerRespawnMessage {
  type: 'player-respawn';
  player: PlayerState;
}

export interface PowerUpCollectedMessage {
  type: 'power-up-collected';
  powerUpId: string;
  playerId: string;
  powerUpType: PowerUpType;
}

export interface NpcConvertedMessage {
  type: 'npc-converted';
  npcId: string;
  convertedBy: string;
  targetNodeId: string;
}

export interface HintMessage {
  type: 'hint';
  nodeId: string;
  hint: string;
  fromNpcId: string;
}

export interface ChatBroadcastMessage {
  type: 'chat-broadcast';
  sender: string;
  senderId: string;
  text: string;
  timestamp: number;
}

export interface RoomStatsMessage {
  type: 'room-stats';
  playerCount: number;
  aliveCount: number;
  players: Array<{ id: string; username: string; score: number; health: number; maxHealth: number; }>;
  wave: number;
  puzzleProgress: number;
  puzzleSolved: boolean;
  canRejoin: boolean;
}

export interface RoomTerminatedMessage {
  type: 'room-terminated';
  reason: string;
}

/** Event that happened during a room's lifetime, for the post-game log */
export interface RoomEvent {
  time: number;       // timestamp ms
  event: string;      // e.g. 'player-joined', 'player-died', 'npc-converted', 'puzzle-progress'
  actor?: string;     // username or entity id
  detail?: string;    // human-readable detail
}

/** Sent when all players die — room is archived, not deleted */
export interface RoomEndedMessage {
  type: 'room-ended';
  reason: string;
  duration: number;   // total room duration in seconds
  finalWave: number;
  finalPuzzleProgress: number;
  players: Array<{ id: string; username: string; score: number; }>;
  eventLog: RoomEvent[];
}

/** Sent to all clients while in the lobby (waiting room) phase */
export interface LobbyStateMessage {
  type: 'lobby-state';
  roomCode: string;
  hostId: string;
  isPrivate: boolean;
  players: Array<{ id: string; username: string; avatarUrl?: string; }>;
}

/** Sent to all clients when the host starts the game */
export interface GameStartedMessage {
  type: 'game-started';
}

export interface ErrorMessage {
  type: 'error';
  code: string;
  message: string;
}

export type ServerMessage =
  | WelcomeMessage
  | StateMessage
  | PlayerJoinedMessage
  | PlayerLeftMessage
  | EntityDestroyedMessage
  | PlayerHitMessage
  | PlayerRespawnMessage
  | PowerUpCollectedMessage
  | NpcConvertedMessage
  | HintMessage
  | ChatBroadcastMessage
  | RoomStatsMessage
  | RoomTerminatedMessage
  | RoomEndedMessage
  | LobbyStateMessage
  | GameStartedMessage
  | ErrorMessage;

// ============================================
// Utility Types
// ============================================

export interface WorldBounds {
  x: number;
  y: number;
  z: number;
}

/** @deprecated Use SPHERE_RADIUS instead. Kept for compatibility. */
export const DEFAULT_BOUNDS: WorldBounds = {
  x: 846,
  y: 846,
  z: 16
};

/** Radius of the sphere world. All entities live on this surface. */
export const SPHERE_RADIUS = 100;

/** Interior radius where puzzle nodes live inside the sphere */
export const PUZZLE_INTERIOR_RADIUS = SPHERE_RADIUS * 0.55;

/**
 * Fraction of the remaining gap a puzzle node is pulled toward its E8 vertex
 * per alignment step, by one player standing in range.
 *
 * Shared so solo and multiplayer align at the same speed. The server used to
 * run this 3.3× faster than the client (0.05 against 0.015), which made the
 * same node feel different depending on the mode.
 */
export const NODE_ALIGN_RATE = 0.015;

/** Gap at which a node snaps onto its vertex and locks. */
export const NODE_CONNECT_DIST = 8;

/**
 * Fraction of the remaining gap a converted satellite closes **per second**
 * while orbiting its assigned node.
 *
 * A player parked on a node closes ~26% of the gap per second
 * (NODE_ALIGN_RATE, applied ~20×/s), so one satellite is worth about a tenth of
 * a player: it takes ~8.5s to walk a node from a typical scatter distance down
 * to the lock radius, against a player's ~0.75s.
 *
 * It used to be 1% of the gap per *hint*, and hints fire every 4-7s — about
 * two minutes per node, or 1/165th of a player. Converting an NPC had no
 * measurable effect on the puzzle at all.
 *
 * Satellites still cannot *lock* a node; only a player can. They soften it.
 */
export const SATELLITE_ALIGN_RATE = 0.026;

export const TICK_RATE = 30; // ticks per second
export const TICK_INTERVAL = 1000 / TICK_RATE; // ~33ms
export const MAX_PLAYERS = 8;

// Entity counts (scaled for sphere surface area)
export const ASTEROID_COUNT = 100;
export const POWER_UP_COUNT = 20;
export const BASE_NPC_COUNT = 2;
// There is no PUZZLE_NODE_COUNT: the node count is whatever the current wave
// of the E8 root system holds (20 on wave 1, 240 across all six). The old
// constant said 13, was never imported anywhere, and is where the "12 puzzle
// nodes" claim in the docs came from.