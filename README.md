# *Space Game

A mobile-first, responsive, fullscreen 3D multiplayer space game built with SvelteKit, Threlte (Three.js), and Cloudflare Workers + Durable Objects.

## Game Overview

**Solo Mode:** Pilot your ship across the surface of a sphere, convert hostile NPCs into allied satellites, collect power-ups, and survive waves of enemies. A hidden puzzle structure exists within the sphere — not obvious when playing alone.

**Multiplayer Mode:** As players join, NPC bots decrease. The hidden puzzle reveals itself — players collaborate to align puzzle nodes into a symmetrical structure by converting NPCs and interacting with nodes directly.

## Controls

**Desktop:** WASD/Arrows to move, Mouse to aim, Click/Space to shoot. Puzzle
nodes align by flying near them — there is no interact key.

**Mobile:** Left virtual joystick to move, Right virtual joystick to aim, Tap fire button to shoot.

## Tech Stack

- **SvelteKit** — App framework
- **Threlte** — Svelte + Three.js for 3D rendering
- **Cloudflare Workers + Durable Objects** — Real-time multiplayer (WebSocket)
- **Cloudflare Pages** — Deployment target

## Development

```bash
npm install
npm run dev
```

## Sign-in and identity

- `SESSION_SECRET` must be set, with the same value, on the Pages project and on
  `game-worker`. Without it nobody is signed in. Local dev uses a fixed dev value.
- Sessions, socket tickets and calls to the Durable Objects are HMAC-signed
  (`src/lib/server/signed.ts`). The objects trust no identity or internal call
  without a signature, because older Pages builds share them.
- The acceptance rules are proved in `dafny/AccessCore.dfy`; rebuild with
  `npm run build:dafny`.

## Discord roles

- `src/lib/server/discordRoles.ts` gives roles in the Discord server through SpaceBot:
  Player (a signed-in player starts a game), Winner (finishes one) and Top 10
  (first ten places on the leaderboard; lost when they drop out).
- `SPACEBOT_TOKEN` is a secret on the Pages project. Without it nothing is sent.
  Never keep it in KV: old Pages builds can write there.
- SpaceBot must have an official guild set for `starspace-game`, with the
  integration enabled in it. It needs Manage Roles.

## Deployment to Cloudflare Pages

1. Create a new GitHub repository and push this code
2. Go to the Cloudflare dashboard -> Pages
3. Click "Create a project" -> "Connect to Git"
4. Select your repository
5. Configure build settings:
   - **Build command:** `npm run build`
   - **Build output directory:** `.svelte-kit/cloudflare`
   - **Node.js version:** 22+ (set in Environment Variables: `NODE_VERSION` = `22`)
6. Click "Save and Deploy"

## Multiplayer Server

Multiplayer runs on Cloudflare Workers with Durable Objects for room-based WebSocket connections. Each room is a Durable Object that handles:

- Player join/leave events
- Position synchronization (~20 ticks/sec server-authoritative)
- Puzzle state sharing
- Chat messages

The game gracefully falls back to solo mode when no server is available.

## Related repositories

Internal planning, design and docs live in a separate private repository,
`starspacegroup/game-umbrella`, which has this repository checked out at `game/`. Nothing in
it is needed to build or run this one.
