import { apiOrigin } from './apiOrigin';
import { bearerFetch, readApiResponse, withRequestTimeout } from './bearerFetch';
import { getAccessToken, signOut } from './session';
export async function api<T>(
  path: string,
  options: { method?: string; body?: unknown; key?: string } = {},
): Promise<T> {
  if (!apiOrigin) throw new Error('Configure an HTTPS API address to continue');
  const token = getAccessToken();
  if (!token) throw new Error('Sign in to continue');
  return withRequestTimeout(async (signal) => {
    let response: Response;
    try {
      response = await bearerFetch(`${apiOrigin.replace(/\/$/, '')}/api${path}`, {
        method: options.method ?? 'GET',
        signal,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(options.key ? { 'Idempotency-Key': options.key } : {}),
        },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      });
    } catch {
      throw new Error('Could not reach the factory API. Check your connection, then retry.');
    }
    // A timed-out request or a response from an earlier account must not end the current session.
    if (!signal.aborted && response.status === 401 && token === getAccessToken()) void signOut();
    return (await readApiResponse(response)) as T;
  }, 20000);
}
export type StaffOrder = {
  _id: string;
  code: string;
  customerName: string;
  customerPhone?: string;
  subtotalPaise?: number;
  status: string;
  channel: string;
  createdAt: string;
  items: { productId: string; name: string; sku: string; qty: number; unitPricePaise?: number }[];
  statusHistory: { status: string; at: string }[];
};
export type StaffProduct = { _id: string; name: string; sku: string; stock: number };
export type Page<T> = { items: T[]; page: number; limit: number; total: number };

export type FactoryProfile = { role: 'owner' | 'staff'; shopName?: string };
export type StockMovement = {
  _id: string;
  type: 'receive' | 'reserve' | 'restock';
  qty: number;
  balanceAfter: number;
  note?: string;
  createdAt: string;
};
