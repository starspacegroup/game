# The home page clip

`static/gameplay.*.webp` is 23 seconds of the real game: six waves, solo and
multiplayer in turn, then the success screen. Make it again when the game's look
or rules change.

`stage.js` sets up a moment near the end of each wave and flies the ships. The
game does everything else. Each scene is one wave: the last node locks and the
wave counter goes up. Multiplayer is a real local room with three players. In
wave 6 the room does not damage the players, so that they reach the ending.

Players must find the real message at the end by themselves, so the success
screen shows a test message and the clip does not name the structure.

The game runs at a third of its speed while it is filmed, and the clip plays at
true speed. This keeps it smooth on a busy computer.

The room server needs a message that sets up a scene. It must never be deployed,
so it lives in `staging.patch` and goes into a copy of the repo.

1. Copy the repo without `.env`, `.git`, `.wrangler` and `.svelte-kit`. Go into
   the copy and run `patch -p1 < scripts/clip/staging.patch`.
2. In the copy, run `npx vite dev --port 4311 --strictPort --host 127.0.0.1`.
3. In the copy's `game-worker`, run
   `npx wrangler dev --port 4202 --ip 127.0.0.1 --var SESSION_SECRET:dev-only-secret`.
4. Run `node scripts/clip/record.mjs TAKE_DIR`. It needs `puppeteer-core`; if it
   is not installed here, give its path in `PUPPETEER`. Chrome is headless and
   muted. Each scene should report 20 fps or more.
5. Run `node scripts/clip/build.mjs TAKE_DIR`. It needs
   `uv` and `ffmpeg`. It writes the clip at 1280 and 960 pixels wide, the still,
   `src/lib/clip.json` with their names, and `src/lib/audio/clip-sound.json` with
   the sounds and the music's mood.

A webp has no sound. The page plays the game's own effects and music at the times
in `clip-sound.json` (`src/lib/audio/preview.ts`). The sound button starts the
clip again, so that both begin together.
