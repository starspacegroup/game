import { redirect } from '@sveltejs/kit';
import { DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET } from '$env/static/private';
import type { RequestHandler } from './$types';
import { sealSession } from '$lib/server/access';
import { sessionSecret } from '$lib/server/secret';

interface DiscordTokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token: string;
  scope: string;
}

interface DiscordUserResponse {
  id: string;
  username: string;
  avatar: string | null;
  discriminator: string;
  email?: string;
}

export const GET: RequestHandler = async ({ url, cookies, platform }) => {
  const code = url.searchParams.get('code');

  if (!code) {
    throw redirect(302, '/?error=no_code');
  }

  const secret = sessionSecret(platform);
  if (!secret) {
    throw redirect(302, '/?error=auth_unavailable');
  }

  try {
    // Exchange code for access token
    const tokenResponse = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: new URLSearchParams({
        client_id: DISCORD_CLIENT_ID,
        client_secret: DISCORD_CLIENT_SECRET,
        grant_type: 'authorization_code',
        code,
        // Must equal the redirect_uri sent at authorize time; Discord checks it against the
        // registered list. Use the path actually hit so both the old and new route work.
        redirect_uri: `${url.origin}${url.pathname}`
      })
    });

    if (!tokenResponse.ok) {
      throw redirect(302, '/?error=token_failed');
    }

    const tokenData = await tokenResponse.json() as DiscordTokenResponse;

    // Get user info
    const userResponse = await fetch('https://discord.com/api/users/@me', {
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`
      }
    });

    if (!userResponse.ok) {
      throw redirect(302, '/?error=user_failed');
    }

    const userData = await userResponse.json() as DiscordUserResponse;

    // Store session in HTTP-only cookie (persists across browser sessions)
    const session = await sealSession({
      id: userData.id,
      username: userData.username,
      avatar: userData.avatar,
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token,
      expiresAt: Date.now() + tokenData.expires_in * 1000
    }, secret);

    cookies.set('session', session, {
      path: '/',
      httpOnly: true,
      secure: url.protocol === 'https:',
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 * 30 // 30 days
    });

    // The page reads the user from the server session; nothing goes in the URL.
    throw redirect(302, '/');
  } catch (e) {
    if ((e as { status?: number; }).status === 302) throw e;
    throw redirect(302, '/?error=auth_failed');
  }
};
