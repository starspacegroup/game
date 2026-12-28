import { currentSet, mergeCollections, type FragmentCollection } from '$lib/game/fragments';

type Store = Pick<KVNamespace, 'get' | 'put'>;

// Used in dev, where there is no KV.
const memory = new Map<string, string>();
const devStore = {
	get: async (key: string) => memory.get(key) ?? null,
	put: async (key: string, value: string) => void memory.set(key, value)
} as unknown as Store;

const keyOf = (userId: string) => `user:${userId}:fragments`;

/**
 * A player's one puzzle, filled by solo and multiplayer games alike.
 *
 * The two modes used to have a set each. Those are joined the first time and
 * then left as they were. A failed read throws: treating it as an empty set
 * would let the next piece overwrite the whole collection.
 */
export async function loadFragments(kv: Store = devStore, userId: string): Promise<FragmentCollection> {
	const read = async (key: string) => {
		const raw = await kv.get(key);
		return raw ? (JSON.parse(raw) as FragmentCollection) : null;
	};
	const key = keyOf(userId);
	const current = await read(key);
	if (current) return currentSet(current);
	const [solo, multi] = await Promise.all([read(`${key}:solo`), read(`${key}:multi`)]);
	return currentSet(mergeCollections(solo, multi));
}

export async function saveFragments(kv: Store = devStore, userId: string, collection: FragmentCollection): Promise<void> {
	await kv.put(keyOf(userId), JSON.stringify(collection));
}

/**
 * Whether a player has beaten the game. Only a finished game writes the one set.
 * Before that a piece came per wave, so six solo pieces are all six waves.
 */
export async function hasFinishedAGame(kv: Store, userId: string): Promise<boolean> {
	const key = keyOf(userId);
	if (await kv.get(key)) return true;
	const solo = await kv.get(`${key}:solo`);
	return solo !== null && (JSON.parse(solo) as FragmentCollection).fragments.length >= 6;
}
