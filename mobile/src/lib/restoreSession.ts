export const TOKEN_KEY = 'polyops.bearer';
export const LEGACY_KEY = 'packbay.bearer';

type TokenStorage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};

export async function readStoredToken(storage: TokenStorage) {
  const current = await storage.getItem(TOKEN_KEY);
  if (current) return current;
  const previous = await storage.getItem(LEGACY_KEY);
  if (previous) {
    await storage.setItem(TOKEN_KEY, previous);
    await storage.removeItem(LEGACY_KEY);
  }
  return previous;
}

export async function restoreSession(read: () => Promise<string | null>) {
  try {
    return { token: await read(), error: null };
  } catch {
    return {
      token: null,
      error: new Error('Could not read the saved session. Sign in again to continue.'),
    };
  }
}
