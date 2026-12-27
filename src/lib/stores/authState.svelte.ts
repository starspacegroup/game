/** Reactive auth state for Discord login */
class AuthStore {
  isLoggedIn = $state(false);
  userId = $state<string | null>(null);
  username = $state<string | null>(null);
  avatar = $state<string | null>(null);
  isSuperAdmin = $state(false);

  setUser(user: { id: string; username: string; avatar: string | null; }): void {
    this.isLoggedIn = true;
    this.userId = user.id;
    this.username = user.username;
    this.avatar = user.avatar;

    // Persist to localStorage
    if (typeof localStorage !== 'undefined') {
      // Only these three fields: older builds also stored a Discord token here.
      const { id, username, avatar } = user;
      localStorage.setItem('discord_auth', JSON.stringify({ id, username, avatar }));
    }
  }

  logout(): void {
    this.isLoggedIn = false;
    this.userId = null;
    this.username = null;
    this.avatar = null;
    this.isSuperAdmin = false;

    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('discord_auth');
    }
  }

  loadFromStorage(): void {
    if (typeof localStorage === 'undefined') return;

    const stored = localStorage.getItem('discord_auth');
    if (stored) {
      try {
        const user = JSON.parse(stored);
        this.isLoggedIn = true;
        this.userId = user.id;
        this.username = user.username;
        this.avatar = user.avatar;
          } catch {
        localStorage.removeItem('discord_auth');
      }
    }
  }

  setSuperAdmin(value: boolean): void {
    this.isSuperAdmin = value;
  }

  get avatarUrl(): string | null {
    return avatarUrlFor(this.userId, this.avatar);
  }
}

/** Where a user's picture lives, or null when they have none. */
export function avatarUrlFor(userId: string | null, avatar: string | null): string | null {
  if (!userId || !avatar) return null;
  // Dev virtual sessions (/api/auth/dev-login) store a ready-made URL rather
  // than a Discord avatar hash — pass those through as-is.
  if (avatar.startsWith('/') || avatar.startsWith('http')) return avatar;
  return `https://cdn.discordapp.com/avatars/${userId}/${avatar}.png`;
}

export const authState = new AuthStore();
