import { readdirSync } from 'node:fs';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { changed, compare, meaning, sources } from './sources.mjs';

describe('home page clip', () => {
	it('shows the game as it is now', () => {
		expect(changed(), 'The game changed since the home page clip was filmed. Run `npm run clip` to film it again, or `npm run clip:same` if none of this can be seen in it').toEqual([]);
	});

	it('watches everything that draws the game, and not the pages around it', () => {
		const files = Object.keys(sources());
		for (const f of readdirSync('src/lib/components/game')) expect(files).toContain(`src/lib/components/game/${f}`);
		for (const f of ['src/lib/components/ui/HUD.svelte', 'src/lib/components/ui/SolveReveal.svelte', 'src/lib/game/threat.ts', 'src/lib/server/GameRoom.ts', 'three']) expect(files).toContain(f);
		for (const f of files) expect(f).not.toMatch(/WelcomeScreen|routes|audio|clip\.json|\.test\./);
	});

	it('names exactly the files that differ', () => {
		const set = fc.dictionary(fc.constantFrom('a', 'b', 'c', 'd', 'e'), fc.constantFrom('1', '2'));
		fc.assert(fc.property(set, set, (x, y) => {
			const names = compare(x, y);
			for (const f of 'abcde') expect(names.includes(f)).toBe(x[f] !== y[f]);
			expect(names).toEqual(compare(y, x));
		}));
	});

	it('sees a change in code, and not one in comments or layout', () => {
		const word = fc.stringMatching(/^[a-z]{1,8}$/);
		fc.assert(fc.property(word, word, word, (name, value, note) => {
			const code = `const ${name} = '${value}'; // x\nuse(${name});`;
			expect(meaning(`// ${note}\n/* ${note}\n * ${note} */\n${code.replace('\n', '\n\n\t')}\n<!-- ${note} -->`)).toBe(meaning(code));
			expect(meaning(code.replace(`'${value}'`, `'${value}x'`))).not.toBe(meaning(code));
		}));
		expect(meaning("const u = 'https://a.b';")).not.toBe(meaning("const u = 'https://a.c';"));
	});
});
