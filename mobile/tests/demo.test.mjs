import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError, readApiResponse, reconcileStatus } from '../src/lib/bearerFetch.ts';
import { readStoredToken, LEGACY_KEY, TOKEN_KEY } from '../src/lib/restoreSession.ts';

function conflict(code = 'ILLEGAL_TRANSITION', status = 409) {
  return readApiResponse(Response.json({ error: { code, message: 'Order changed' } }, { status }));
}

test('AC44: a retried transition succeeds only when the fresh order confirms its target', async () => {
  const reload = async () => ({ status: 'packed' });
  assert.deepEqual(await reconcileStatus('packed', () => conflict(), reload), await reload());
  await assert.rejects(reconcileStatus('shipped', () => conflict(), reload), /Order changed/);
  assert.deepEqual(await reconcileStatus('packed', reload, assert.fail), await reload());
});

test('AC51: another 409 code succeeds when the refreshed status matches', async () => {
  const fresh = { status: 'packed' };
  assert.equal(await reconcileStatus('packed', () => conflict('OTHER'), async () => fresh), fresh);
});

test('AC52: a differing status preserves the original 409 after one reload', async () => {
  const original = new ApiError(409, 'OTHER', 'Order changed');
  let calls = 0;
  await assert.rejects(reconcileStatus('packed', async () => { throw original; }, async () => {
    calls++;
    return { status: 'shipped' };
  }), error => error === original);
  assert.equal(calls, 1);
});

test('AC53: a failed reload preserves the original conflict', async () => {
  const original = new ApiError(409, 'ILLEGAL_TRANSITION', 'Order changed');
  await assert.rejects(reconcileStatus('packed', async () => { throw original; }, async () => {
    throw new Error('Offline');
  }), error => error === original);
});

test('AC54: non-409 and non-API failures propagate without reloading', async () => {
  for (const original of [new ApiError(403, 'FORBIDDEN', 'Denied'), new Error('Offline')]) {
    let calls = 0;
    await assert.rejects(reconcileStatus('packed', async () => { throw original; }, async () => {
      calls++;
      return { status: 'packed' };
    }), error => error === original);
    assert.equal(calls, 0);
  }
});

test('AC45: migrate an existing bearer once, never replacing a newer session', async () => {
  const old = crypto.randomUUID();
  const values = new Map([[LEGACY_KEY, old]]);
  const storage = {
    getItem: async key => values.get(key) ?? null,
    setItem: async (key, value) => values.set(key, value),
    removeItem: async key => values.delete(key),
  };
  await assert.rejects(readStoredToken({ ...storage, setItem: async () => { throw Error('disk'); } }), /disk/);
  assert.equal(values.get(LEGACY_KEY), old);
  assert.equal(await readStoredToken(storage), old);
  assert.equal(values.get(TOKEN_KEY), old);
  assert.equal(values.has(LEGACY_KEY), false);
  const next = crypto.randomUUID();
  values.set(TOKEN_KEY, next);
  values.set(LEGACY_KEY, old);
  assert.equal(await readStoredToken(storage), next);
});

test('AC48: Expo defaults to the deployed HTTPS API and respects an explicit rehearsal origin', async () => {
  const previous = process.env.EXPO_PUBLIC_API_URL;
  try {
    delete process.env.EXPO_PUBLIC_API_URL;
    assert.equal((await import('../src/lib/apiOrigin.ts?default')).apiOrigin, 'https://polyops-api.rajatsrivastav.dev');
    process.env.EXPO_PUBLIC_API_URL = ' https://rehearsal.example ';
    assert.equal((await import('../src/lib/apiOrigin.ts?local')).apiOrigin, 'https://rehearsal.example');
    process.env.EXPO_PUBLIC_API_URL = 'rehearsal.example';
    assert.equal((await import('../src/lib/apiOrigin.ts?unsafe')).apiOrigin, '');
    process.env.EXPO_PUBLIC_API_URL = 'http://192.0.2.10:3000';
    assert.equal((await import('../src/lib/apiOrigin.ts?http-lan')).apiOrigin, '');
  } finally {
    if (previous === undefined) delete process.env.EXPO_PUBLIC_API_URL;
    else process.env.EXPO_PUBLIC_API_URL = previous;
  }
});
