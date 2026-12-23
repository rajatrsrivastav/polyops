import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readApiResponse } from '../src/lib/bearerFetch.ts';
import { restoreSession } from '../src/lib/restoreSession.ts';

test('unreadable storage returns a signed-out state with a recovery message', async () => {
  const state = await restoreSession(async () => { throw new Error('Storage unavailable'); });
  assert.equal(state.token, null);
  assert.match(state.error.message, /Sign in again/);
});

test('first launch and restored sessions do not report storage errors', async () => {
  for (const token of [null, crypto.randomUUID()]) {
    assert.deepEqual(await restoreSession(async () => token), { token, error: null });
  }
});

test('invalid successful responses surface a retry instead of blank data', async () => {
  for (const body of ['<html>Unavailable</html>', '', 'null', '[]', 'true']) {
    await assert.rejects(readApiResponse(new Response(body)), /invalid response.*retry/);
  }
});

test('empty lists and a successful archive remain valid', async () => {
  const page = { items: [], total: 0, limit: 20, page: 1 };
  assert.deepEqual(await readApiResponse(Response.json(page)), page);
  assert.equal(await readApiResponse(new Response(null, { status: 204 })), undefined);
});

test('API errors preserve stock conflicts and handle a non-JSON gateway error', async () => {
  const conflict = Response.json({ error: { message: 'Insufficient stock' } }, { status: 409 });
  await assert.rejects(readApiResponse(conflict), /Insufficient stock/);
  await assert.rejects(readApiResponse(new Response('Unavailable', { status: 503 })), /Request failed/);
});
