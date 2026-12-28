// node scripts/hero/build.mjs — writes the hero and its still frame into static/.
import { writeFileSync } from 'node:fs';
import { hero, still } from './scene.mjs';

const at = (name) => new URL(`../../static/${name}`, import.meta.url);
writeFileSync(at('hero.svg'), hero());
writeFileSync(at('hero-still.svg'), still(19));
