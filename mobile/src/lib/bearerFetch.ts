// React Native shares its cookie jar by default. This client authenticates with bearer tokens.
export function bearerFetch(url: string, options: RequestInit) {
  return fetch(url, { ...options, credentials: 'omit' });
}

export async function withRequestTimeout<T>(request: (signal: AbortSignal) => Promise<T>, timeoutMs: number) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('The factory API took too long to respond. Check your connection.'));
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([request(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function reconcileStatus<T extends { status: string }>(
  target: string, patch: () => Promise<T>, reload: () => Promise<T>,
): Promise<T> {
  try {
    return await patch();
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 409) throw error;
    let current: T;
    try {
      current = await reload();
    } catch {
      throw error;
    }
    if (current.status !== target) throw error;
    return current;
  }
}

// Archive returns 204. Other successful business endpoints return JSON objects.
export async function readApiResponse(response: Response): Promise<unknown> {
  if (response.status === 204) return undefined;
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = data && typeof data === 'object' && 'error' in data ? data.error : null;
    if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
      const code = 'code' in error && typeof error.code === 'string' ? error.code : '';
      throw new ApiError(response.status, code, error.message);
    }
    throw new Error('Request failed. Please retry.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('The factory API returned an invalid response. Please retry.');
  }
  return data;
}
