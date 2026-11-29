import { redirect } from '@sveltejs/kit';
import { DISCORD_CLIENT_ID } from '$env/static/private';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url }) => {
  // Chrome shows a "Security error" page for /api/auth/callback (found 2026-11-29), so the
  // return path is /auth/discord/return. The old route still works for in-flight logins.
  const redirectUri = `${url.origin}/auth/discord/return`;

  const params = new URLSearchParams({
    client_id: DISCORD_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'identify'
  });

  throw redirect(302, `https://discord.com/api/oauth2/authorize?${params}`);
};
