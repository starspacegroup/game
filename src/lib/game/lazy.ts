// The two heavy chunks. The browser caches each import, so calling these again
// costs nothing.
export const loadSession = () => import('$lib/game/session');
export const loadGameView = () => import('$lib/components/InGame.svelte');
