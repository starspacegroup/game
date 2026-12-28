# The home page clip

`static/gameplay.*.webp` is 23 seconds of the real game: six waves, solo and
multiplayer in turn, then the success screen.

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

## Make it again

`npm run clip` does it all: it copies the repo to `~/.cache/space-game-clip`,
patches the copy, starts the page (4311) and the room server (4202), films, and
builds. It films a scene again if it is under 20 fps or its wave was not
finished. If it cannot get a good take, it leaves the old clip in place. It needs
Chrome, `uv` and `ffmpeg`. Chrome is headless and muted. Look at the result
before you commit it.

It writes the clip at 1280 and 960 pixels wide, the still, `src/lib/clip.json`
with their names, `src/lib/audio/clip-sound.json` with the sounds and the music's
mood, and `made-from.json`.

## How we know it is out of date

`made-from.json` has a hash of every file the clip depends on: what
`InGame.svelte` imports, the room, the three.js libraries, and these scripts.
`sources.test.mjs` compares it with the code now, so `npm test` and CI fail when
the game has changed, and name the files. Comments and layout do not count.

If the change cannot be seen in the clip, run `npm run clip:same`. If you are
not sure, film it.

A webp has no sound. The page plays the game's own effects and music at the times
in `clip-sound.json` (`src/lib/audio/preview.ts`). The sound button starts the
clip again, so that both begin together. New
music is heard on the home page without a new clip.
