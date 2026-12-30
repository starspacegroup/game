# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Where this sits

This repo is normally checked out at `game/` inside the private umbrella repo
`starspacegroup/game-umbrella` (planning, design, docs). Workspace-only planning stays there;
never copy it into this repo.

## Commands

```bash
npm run dev          # Start dev server on port 4201
npm run build        # Production build (Cloudflare Pages)
npm run preview      # Preview production build on port 4201
npm run check        # Type-check with svelte-check
npm run check:watch  # Type-check in watch mode
npm test             # bun test: wave sizes, headless six-wave playthrough, threat properties
```

Validate with `npm run check` (keep it at 0/0) and `npm test`.

**The dev server exits on its own, and it takes the dev tunnel down with it.**
Observed four times in one session (2026-07-26), always a clean exit — code 0,
no error in its output. Expect to restart `npm run dev` periodically, and check
it before assuming the tunnel is broken:

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:4201/
```

**It is Vite that exits**, not the worker: under `dev:full` the log always ends
`vite ... exited with code 0` and only then `wrangler dev exited with code 0` —
`concurrently` tearing down the survivor. So a death costs multiplayer too, not
just the tunnel origin.

Two theories have been tested and neither holds:

- **`svelte-kit sync`** (run by `npm run check` and `npm run build`, which
  rewrites `.svelte-kit/generated/*` and reloads every route). Deaths have
  followed those commands, but a controlled run of
  `npx svelte-check --tsconfig ./tsconfig.json` then polling for 30s produced
  the same reload lines and survived, and deaths have happened over an hour
  after the last such command.
- **Vite exiting on stdin EOF** — the classic cause of a silent code-0 exit.
  Ruled out 2026-07-28: it died twice while started with `< /dev/null`.

Lifetimes are wildly variable — 2h45m and then 25m on 2026-07-28 — so it is not
a timeout either. Still unexplained; don't treat any correlation as a diagnosis.

If you need it to stay up (a tunnel, a long session), supervise it rather than
babysitting — a `while true; do npm run dev:full < /dev/null; sleep 3; done`
loop is enough, ideally with a guard that gives up on repeated instant exits.

Copy `.env.example` to `.env` before either command — `$env/static/private`
errors on imports it can't resolve, so a missing file fails the build.

### Dev virtual login

`npm run dev` shows a **DEV LOGIN** panel on the welcome screen: pick any
username, optionally tick "super admin", and it mints the same `session` cookie
the Discord callback writes — no Discord app needed. Also scriptable:

```bash
curl -X POST localhost:4201/api/auth/dev-login -H 'Content-Type: application/json' \
  -d '{"username":"Tester","superAdmin":true}' -c jar.txt
open 'http://localhost:4201/api/auth/dev-login?username=Tester&superAdmin=1'  # or via browser
```

Dev accounts get a generated avatar instead of a Discord one: `$lib/devAvatar`
builds a deterministic SVG in the style of a Discord *default* avatar — the
white Clyde mark on a flat colour — served from `/api/auth/dev-avatar/<id>.svg`.
The palette is Discord's own six colours plus six more in the same register;
colours repeat across accounts the same way Discord's do, so don't rely on
colour alone to tell more than a few test accounts apart. The session stores
that path in `avatar` where a real session stores a Discord hash, and
`authState.avatarUrl` passes through anything starting with `/` or `http`
rather than prefixing the CDN. Same-origin, so it also loads into the ship's
canvas texture without tainting it.

Every part of it is gated on `dev` from `$app/environment`, so a production
build dead-code-eliminates both endpoints to a bare 404, drops the UI, and
strips the dev branch from `isSuperAdmin()`. `hooks.server.ts` also deletes any
`dev: true` cookie it sees outside dev. Keep all these gates when touching this.

## Tech Stack

- **SvelteKit 2.x + Svelte 5** (runes: `$state`, `$props`, `$derived`, `$effect`)
- **Threlte v8** (@threlte/core, @threlte/extras) — Svelte 5 Three.js wrapper
- **Three.js 0.172.0** — 3D rendering
- **Cloudflare Pages** with Durable Objects for multiplayer
- **Discord OAuth** for authentication

## Architecture

### State Management (dual-layer)

The game uses two distinct state layers for performance:

1. **World state** (`src/lib/game/world.ts`) — Plain JS objects (non-reactive). Entity positions, velocities, and physics data are updated directly on Three.js objects via mesh refs. This avoids Svelte reactivity overhead at 60fps.

2. **UI state** (`src/lib/stores/gameState.svelte.ts`) — Svelte 5 `$state` class pattern for reactive UI values (score, health, phase, messages). Entity ID arrays are reactive to control which components render, but the entity data itself is not.

### Game Loop

`GameWorld.svelte` runs the main loop via `useTask(delta)` from @threlte/core:

```
useTask(delta) →
  updatePlayer → updateShooting → updateLasers →
  updateAsteroids → updateNpcs → updatePowerUps →
  handleCollisions (~20fps) → updatePuzzle →
  updateEntityLists (~7fps) → syncMultiplayer (~20fps) →
  respawnEntities (~6s) → checkGameOver
```

Delta is clamped to 0.1s to prevent physics explosions on tab-switch. Different systems run at different rates using cooldown timers.

### Sphere World

The world is a sphere with `SPHERE_RADIUS = 200`. Players fly on the surface. All positions are 3D vectors projected onto the sphere via `projectToSphere()`. Navigation uses tangent-frame movement with parallel-transported "up" vector (`world.playerUp`) using Rodrigues rotation to prevent orientation snaps at the poles. Distance uses `sphereDistance()` (chord distance). The `chunk.ts` module provides sphere-aware spatial utilities: `toSpherical()`, `fromSpherical()`, `arcDistance()`, and `SpatialHash`. Puzzle nodes exist inside the sphere at `PUZZLE_INTERIOR_RADIUS`. In multiplayer, the client sends world-space velocity vectors to the server, eliminating tangent-frame mismatch.

### Multiplayer

- **Client**: `socketClient.ts` connects via WebSocket, sends inputs at 50ms intervals
- **Server**: `GameRoom.ts` (Durable Object) runs at 20 ticks/sec, broadcasts full world state
- **Fallback**: Solo mode if server is unavailable
- **Rooms**: `/api/game/rooms` endpoint for listing/creating/joining rooms
- **Protocol**: Shared types in `src/lib/shared/protocol.ts`

### Entity Lifecycle

Entities are generated procedurally (`src/lib/game/procedural.ts`) on the sphere surface via `randomSpherePosition()` / `randomSpherePositionNear()`, updated per-frame in the game loop, culled by `RENDER_DISTANCE` (100 chord units) for rendering, and respawned on intervals. Entity IDs use prefixed counters: `ast_`, `npc_`, `laser_`, `pu_`.

### Collision Detection

Simple distance-based (sum of radii vs chord distance). Uses `sphereDistance()` for accurate 3D collision on the sphere surface. No physics engine.

### Puzzle System

Nodes are the **240 E8 roots**, projected to 3D by the H3 basis (`e8.ts`) and placed inside the sphere. They are not random: each node's *target* is a lattice vertex, and only its *start* position is scattered. Six waves reveal them as contiguous bands of the radius-sorted roots — **20, 28, 36, 44, 52, 60** nodes, computed by `computeWaveSizes()` so the curve climbs. Past-wave nodes render locked at their vertices; future waves are not generated.

> Wave sizes are computed, not hardcoded per shell. The projection makes seven shells of `[4, 24, 40, 78, 40, 24, 30]` — the biggest in the middle — so no grouping of whole shells gives a rising curve. Don't reintroduce a shell→wave table.

Players and converted NPCs push nodes toward their targets; a node within `NODE_CONNECT_DIST` locks. NPCs convert from hostile to allied via repeated laser hits, then orbit nodes and generate hints. A finished game (all six waves), solo or multiplayer, gives each signed-in player one of the nine `/secrets` fragments: `game/fragmentAward.ts` claims it, `awardFragment` in `game/fragments.ts` holds the rule (one per game id), and `server/fragmentStore.ts` keeps one set per player for both modes (older twelve-piece sets are read through `currentSet`). `SolveReveal` and `FragmentReveal.svelte` show it.

**Solo progression** is checkpointed: the highest wave reached is kept in `localStorage` (`starspace_soloWave`), a death keeps the wave *and* the nodes already aligned in it, and a fully solved lattice rolls into a new run at wave 1. The HUD's node pointer (`gameState.nodeGuide`) aims at the nearest unaligned node — without it a player could not find nodes (~6% of the sphere is in reach of one).

**Enemy escalation** lives in one table, `game/threat.ts` (`threatForWave`), read by both solo (`GameWorld.svelte`) and the server (`GameRoom.ts`): hull, speed, fire rate, spread volleys (wave 3), homing shots (4), gravity wells and blink-jumps (5, solo only), full strength (6). Player lasers deal `PLAYER_LASER_DAMAGE` (30); conversion starts when a hull reaches zero. Wave 1 equals the original enemy — `npm test` checks that and that no wave is easier than the one before.

**Sound**: SFX are synthesised in `audio/sfx.ts` (WebAudio). Music is six layers of one 32 s loop in `audio/stems/`: Arizona Iced synths with VSCO 2 orchestra recordings (CC0), rendered by `scripts/music/render.py` (`uv run`) and faded by the pure rules in `audio/mix.ts`. In a room the server decides what happens, so `audio/roomSounds.ts` works out the sounds from what changed between two updates and `socketClient.ts` plays them; a new effect needs both paths. Levels and the limiter are in `mix.ts`. M toggles mute (`starspace_muted`). Headless runs: launch Chrome with `--mute-audio`.

**Home clip**: `static/gameplay.*.webp` is a 23 s recording of the real game, made by `npm run clip` (see `scripts/clip/README.md`). **When a change can be seen in it, film it again in the same change.** `npm test` fails and names the files when the game has changed since the clip was filmed; `npm run clip:same` is only for changes that do not show. Names carry a content hash, because browsers kept showing an old file. `src/lib/clip.json` and `audio/clip-sound.json` are generated with it; `audio/preview.ts` plays the sound. The page never shows it larger than the 1280 by 800 it was filmed at, which would blur it; frames under 960 pixels and phones get `gameplay-small`. The still shows until the page has loaded, and stays for reduced motion and data saving.

**Alignment and conversion are server-authoritative** (`shared/protocol.ts` holds the shared `NODE_ALIGN_RATE`/`NODE_CONNECT_DIST`). Clients predict locally and are corrected by the next state broadcast; they send nothing back. The `interact` message is a deliberate no-op — see the handler in `GameRoom.ts` before re-enabling it.

## Sign-in and identity

- `SESSION_SECRET` must be set, with the same value, on the Pages project and on
  `game-worker`. Without it nobody is signed in. Local dev uses a fixed dev value.
- Sessions, socket tickets and calls to the Durable Objects are HMAC-signed
  (`src/lib/server/signed.ts`). The objects trust no identity or internal call
  without a signature, because older Pages builds share them.
- The acceptance rules are proved in `dafny/AccessCore.dfy`; rebuild with
  `npm run build:dafny`.

## Discord roles

- `server/discordRoles.ts` gives roles in the Discord server through SpaceBot:
  Player (a signed-in player starts a game), Winner (finishes one) and Top 10
  (first ten places on the leaderboard; lost when they drop out).
- `SPACEBOT_TOKEN` is a secret on the Pages project. Without it nothing is sent.
  Never keep it in KV: old Pages builds can write there.
- SpaceBot must have an official guild set for `starspace-game`, with the
  integration enabled in it. It needs Manage Roles.

## Platform Notes

**Very important:** When you are on Windows (dev or otherwise) → never use `/dev/null`. Use `>nul` or `> NUL` or `1>nul 2>&1` instead.

## Key Conventions

- The menu is rendered on the server and must not import Three.js. Anything that
  needs the world model goes in `game/session.ts` or `components/InGame.svelte`,
  loaded through `game/lazy.ts`
- Things that exist in numbers (puzzle nodes, asteroids, shots) are one
  `InstancedMesh` each. Ships and pickups share geometry. Do not add or remove
  lights during play, and do not put large arrays in `$state` (use `$state.raw`
  or a plain variable)
- Render resolution comes from `game/quality.ts`; no `backdrop-filter` over the canvas
- Constants use `SCREAMING_SNAKE_CASE` (e.g., `SHOOT_COOLDOWN`, `LASER_SPEED`)
- Stores use Svelte 5 `$state` class pattern (not writable stores)
- Three.js objects use Threlte's `<T>` component with `bind:ref` for direct manipulation
- Mobile detected via `navigator.maxTouchPoints` / viewport width, uses VirtualJoystick

## Goals

- **Durable Object storage lifecycle** (goal closed 2026-07-25). Shipped and purged: 22 stale rooms reclaimed, 0.95 MiB → 0.34 MiB. The original "~12.5 GB / $2.30 a month" framing was wrong by ~13,000× — do not cite it. Both halves are deployed — `game-worker` and the Pages build went to prod 2026-08-21. Details in the workspace `ROADMAP.md` and `planning/DECISIONS.md`.

  The rules below still apply — they are why the leaks happened. Keep them in mind when touching `GameRoom.ts`:
  - **Never delete a room's KV pointer without first terminating its DO.** The KV key is the only handle on that DO; drop it first and the storage is orphaned and unfindable. `terminateRoomDO()` in `api/game/rooms` exists for this.
  - **`sessions` does not survive hibernation.** This DO uses `acceptWebSocket()`, and `sessions` is never rebuilt from `getWebSockets()`. Any cleanup keyed on a session lookup will silently not run after an eviction — use `state.getWebSockets().length` for liveness.
  - **`storage.deleteAll()` does not cancel a pending alarm.** Call `deleteAlarm()` too, or the DO wakes forever on an empty room.
  - **Don't reintroduce per-tick persistence.** Saves are transition-driven; `SAVE_INTERVAL_TICKS` is only a safety net.

<!-- deploy-on-merge:start -->
## Deploy on merge

**Merging to `main` deploys to production.** GitHub Actions 'Deploy Game Worker' (deploy-worker.yml) runs on push to main and deploys: Cloudflare; 'Cloudflare Pages' builds main from git (a check run on its head commit).
Before merging or pushing to `main`: say so to David, check that the change is ready to be live, and afterwards confirm the deploy succeeded (a merge is not a deploy until the deploy says success).

_Generated by dirac `.claude/scripts/deploy-facts.py` (2026-12-19). Change the registry, not this block._
<!-- deploy-on-merge:end -->
