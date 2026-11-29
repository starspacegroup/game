// Discord OAuth return path. Same handler as the legacy /api/auth/callback, which Chrome
// flags with a "Security error" interstitial (2026-11-29). See ../../../api/auth/callback.
export { GET } from '../../../api/auth/callback/+server';
