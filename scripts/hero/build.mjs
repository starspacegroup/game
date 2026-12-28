// node scripts/hero/build.mjs: writes the hero, its still frame, and the mood
// the music preview follows.
import { writeFileSync } from 'node:fs';
import { hero, still, mood } from './scene.mjs';

const at = (name) => new URL(`../../${name}`, import.meta.url);
writeFileSync(at('static/hero.svg'), hero());
writeFileSync(at('static/hero-still.svg'), still(17.3));
writeFileSync(at('src/lib/audio/hero-mood.json'), JSON.stringify(mood()) + '\n');
