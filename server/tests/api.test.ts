import { ensureSchema } from '../src/db/schema';
import { query } from '../src/db/pool';
import { markTestDatabaseClosed, reconnectTestDatabase } from './setup';
import request from 'supertest';
import { GoogleGenAI } from '@google/genai';
import { createApp } from '../src/app';
import { AiBrief, InventoryMovement, Order, Product, Shop, User } from '../src/models';
import { readConfig } from '../src/config';
import { verifyBearerToken } from '../src/lib/session';
jest.mock('../src/lib/session', () => ({ verifyBearerToken: jest.fn() }));
jest.mock('@google/genai', () => ({ GoogleGenAI: jest.fn() }));
const verify = jest.mocked(verifyBearerToken);
const app = createApp({
  corsOrigins: ['http://localhost:5173'],
  logLevel: 'silent',
  trustProxyHops: 0,
  rateLimitMax: 10000,
});
let shopId: string;
let productId: string;
async function fixtures(stock = 3) {
  const shop = await Shop.create({ name: 'PolyOps Demo Works', slug: 'polyops-demo', isDemo: true });
  shopId = shop.id;
  await User.createMany([
    { authUserId: 'owner-uid', shopId, role: 'owner', email: 'owner@example.test' },
    { authUserId: 'staff-uid', shopId, role: 'staff', email: 'staff@example.test' },
  ]);
  const product = await Product.create({
    shopId,
    sku: 'HDPE-01',
    name: 'HDPE Granules',
    pricePaise: 18000,
    stock,
    lowStockThreshold: 2,
  });
  productId = product.id;
}
function auth(role = 'owner') {
  return { Authorization: `Bearer ${role}` };
}
function payload(qty = 1) {
  return {
    items: [{ productId, qty }],
    channel: 'purchase_order' as const,
    customerName: 'Demo Moulding Works',
    customerPhone: '9999999999',
  };
}
beforeEach(() => {
  verify.mockReset();
  verify.mockImplementation(async (token: string) => {
    if (!['owner', 'staff', 'stranger'].includes(token)) return null;
    return { authUserId: `${token}-uid` };
  });
});
describe('API foundation', () => {
  test('AC1: health has no authentication or database dependency', async () => {
    const response = await request(app).get('/health');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true, ts: expect.any(String) });
    expect(verify).not.toHaveBeenCalled();
  });
  test('AC2: unknown routes use the documented 404 error shape', async () => {
    const response = await request(app).get('/missing');
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('NOT_FOUND');
  });
  test('AC3: rejects unknown CORS origins and allows the explicit origin', async () => {
    expect((await request(app).get('/health').set('Origin', 'https://evil.example')).status).toBe(
      403,
    );
    const response = await request(app).get('/health').set('Origin', 'http://localhost:5173');
    expect(response.headers['access-control-allow-origin']).toBe('http://localhost:5173');
  });
  test('AC4: readiness pings the connected Postgres database', async () => {
    expect((await request(app).get('/ready')).status).toBe(200);
  });
  test('AC28: liveness stays up while disconnected and readiness returns 503', async () => {
    markTestDatabaseClosed();
    try {
      expect((await request(app).get('/health')).status).toBe(200);
      const response = await request(app).get('/ready');
      expect(response.status).toBe(503);
      expect(response.body.error.code).toBe('NOT_READY');
    } finally {
      await reconnectTestDatabase();
    }
  });
  test('AC5: configuration rejects missing names without leaking supplied values', () => {
    expect(() => readConfig({})).toThrow(/DATABASE_URL/);
    try {
      readConfig({ DATABASE_URL: 'sensitive' });
    } catch (error) {
      expect(String(error)).not.toContain('sensitive');
    }
    expect(() =>
      readConfig({
        DATABASE_URL: 'postgres://local/polyops',
        BETTER_AUTH_SECRET: 'synthetic-test-secret-value-32chars',
        BETTER_AUTH_URL: 'http://localhost:3000',
        CORS_ORIGINS: '*',
      }),
    ).toThrow(/CORS_ORIGINS/);
  });
  test('AC6: malformed JSON and oversized bodies have safe errors', async () => {
    const malformed = await request(app)
      .post('/api/orders')
      .set('Content-Type', 'application/json')
      .send('{');
    expect(malformed.status).toBe(400);
    expect(malformed.body.error.code).toBe('VALIDATION_ERROR');
    const oversized = await request(app)
      .post('/api/orders')
      .send({ text: 'x'.repeat(110000) });
    expect(oversized.status).toBe(413);
    expect(oversized.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });
  test('AC7: global limiter returns the same error envelope', async () => {
    const limited = createApp({
      corsOrigins: [],
      logLevel: 'silent',
      trustProxyHops: 0,
      rateLimitMax: 1,
    });
    await request(limited).get('/missing');
    const response = await request(limited).get('/missing');
    expect(response.status).toBe(429);
    expect(response.body.error.code).toBe('RATE_LIMITED');
  });
});
describe('Authentication and shop isolation', () => {
  test('AC8: missing and invalid tokens return 401', async () => {
    expect((await request(app).get('/api/me')).status).toBe(401);
    expect((await request(app).get('/api/me').set(auth('garbage'))).status).toBe(401);
  });
  test('AC9: unprovisioned Firebase user returns 403', async () => {
    const response = await request(app).get('/api/me').set(auth('stranger'));
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('NOT_PROVISIONED');
  });
  test('AC10: role is loaded from Mongo; staff cannot create products', async () => {
    await fixtures();
    const me = await request(app).get('/api/me').set(auth());
    expect(me.body.role).toBe('owner');
    expect(me.body.shopId).toBe(shopId);
    expect((await request(app).post('/api/products').set(auth('staff')).send({})).status).toBe(403);
  });
  test('AC11: shop A cannot read or change shop B data', async () => {
    await fixtures();
    const otherShop = await Shop.create({ name: 'Other', slug: 'other' });
    const other = await Product.create({
      shopId: otherShop.id,
      name: 'Other',
      sku: 'OTHER',
      pricePaise: 100,
      stock: 8,
    });
    expect((await request(app).get('/api/products').set(auth())).body.total).toBe(1);
    expect(
      (await request(app).patch(`/api/products/${other.id}`).set(auth()).send({ name: 'Changed' }))
        .status,
    ).toBe(404);
    const otherOrder = await Order.create({
      shopId: otherShop.id,
      code: 'PO-0001',
      items: [],
      channel: 'other',
      customerName: 'Demo',
      customerPhone: '9999999999',
      subtotalPaise: 0,
    });
    expect((await request(app).get(`/api/orders/${otherOrder.id}`).set(auth())).status).toBe(404);
    expect(
      (
        await request(app)
          .patch(`/api/orders/${otherOrder.id}/status`)
          .set(auth('staff'))
          .send({ to: 'packed' })
      ).status,
    ).toBe(404);
    expect((await Product.findById(other.id))?.stock).toBe(8);
  });
});
describe('Products and stock ledger', () => {
  test('AC12: strict validation rejects stock edits, unknown keys and invalid paging', async () => {
    await fixtures();
    const response = await request(app)
      .patch(`/api/products/${productId}`)
      .set(auth())
      .send({ stock: 99 });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect((await Product.findById(productId))?.stock).toBe(3);
    expect((await request(app).get('/api/products?limit=51').set(auth())).status).toBe(400);
    expect((await request(app).get('/api/products?shopId=other').set(auth())).status).toBe(400);
  });
  test('AC13: duplicate SKU is a 409; search handles regex characters literally', async () => {
    await fixtures();
    const response = await request(app)
      .post('/api/products')
      .set(auth())
      .send({ name: 'Other', sku: 'HDPE-01', pricePaise: 100, lowStockThreshold: 2 });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('DUPLICATE_SKU');
    expect((await request(app).get('/api/products?q=%5B').set(auth())).status).toBe(200);
  });
  test('AC29: editing a name preserves the existing stock threshold', async () => {
    await fixtures();
    await Product.setThreshold(productId, 17);
    const response = await request(app)
      .patch(`/api/products/${productId}`)
      .set(auth())
      .send({ name: 'HDPE Blue Granules' });
    expect(response.status).toBe(200);
    expect(response.body.lowStockThreshold).toBe(17);
    expect(response.body.stock).toBe(3);
  });
  test('AC30: concurrent receipt retries increment stock once and conflicting content is rejected', async () => {
    await fixtures();
    const key = 'c0c0c0c0-1234-4234-8234-c0c0c0c0c0c0';
    const responses = await Promise.all(
      [0, 1].map(() =>
        request(app)
          .post(`/api/products/${productId}/movements`)
          .set(auth('staff'))
          .set('Idempotency-Key', key)
          .send({ qty: 2 }),
      ),
    );
    expect(responses.map((response) => response.status)).toEqual([201, 201]);
    expect((await Product.findById(productId))?.stock).toBe(5);
    expect(await InventoryMovement.count({ type: 'receive' })).toBe(1);
    expect(
      (
        await request(app)
          .post(`/api/products/${productId}/movements`)
          .set(auth('staff'))
          .set('Idempotency-Key', key)
          .send({ qty: 3 })
      ).status,
    ).toBe(409);
    expect((await Product.findById(productId))?.stock).toBe(5);
  });
  test('AC14: receive stock creates exactly one ledger entry and honors retry keys', async () => {
    await fixtures();
    const key = 'b0b0b0b0-1234-4234-8234-b0b0b0b0b0b0';
    for (let n = 0; n < 2; n++) {
      expect(
        (
          await request(app)
            .post(`/api/products/${productId}/movements`)
            .set(auth('staff'))
            .set('Idempotency-Key', key)
            .send({ qty: 4, note: 'Demo delivery' })
        ).status,
      ).toBe(201);
    }
    expect((await Product.findById(productId))?.stock).toBe(7);
    expect(await InventoryMovement.count({ productId, type: 'receive' })).toBe(1);
  });
});
describe('Order reservation and transitions', () => {
  test('AC15: reserve uses DB prices, merges repeated products, and writes a ledger', async () => {
    await fixtures(5);
    const response = await request(app)
      .post('/api/orders')
      .set(auth())
      .send({
        ...payload(),
        items: [
          { productId, qty: 1 },
          { productId, qty: 2 },
        ],
      });
    expect(response.status).toBe(201);
    expect(response.body.status).toBe('pending');
    expect(response.body.subtotalPaise).toBe(54000);
    expect(response.body.items).toHaveLength(1);
    expect((await Product.findById(productId))?.stock).toBe(2);
    expect(await InventoryMovement.count({ productId, type: 'reserve' })).toBe(1);
    expect((await request(app).post('/api/orders').set(auth('staff')).send(payload())).status).toBe(
      403,
    );
    expect(
      (
        await request(app)
          .post('/api/orders')
          .set(auth())
          .send({ ...payload(), subtotalPaise: 1 })
      ).status,
    ).toBe(400);
  });
  test('AC16: insufficient stock rolls back all products, order and movements', async () => {
    await fixtures(1);
    const second = await Product.create({
      shopId,
      sku: 'SECOND',
      name: 'Second',
      pricePaise: 100,
      stock: 0,
    });
    const response = await request(app)
      .post('/api/orders')
      .set(auth())
      .send({
        ...payload(),
        items: [
          { productId, qty: 1 },
          { productId: second.id, qty: 1 },
        ],
      });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('INSUFFICIENT_STOCK');
    expect((await Product.findById(productId))?.stock).toBe(1);
    expect(await Order.count()).toBe(0);
    expect(await InventoryMovement.count()).toBe(0);
  });
  test('AC17: simultaneous buyers cannot oversell the last unit', async () => {
    await fixtures(1);
    const responses = await Promise.all([
      request(app).post('/api/orders').set(auth()).send(payload()),
      request(app).post('/api/orders').set(auth()).send(payload()),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await Product.findById(productId))?.stock).toBe(0);
    expect(await Order.count()).toBe(1);
    expect(await InventoryMovement.count({ type: 'reserve' })).toBe(1);
  });
  test('AC18: concurrent idempotent retries reserve once and conflicting reuse is rejected', async () => {
    await fixtures(3);
    const key = 'a0a0a0a0-1234-4234-8234-a0a0a0a0a0a0';
    const responses = await Promise.all(
      [0, 1].map(() =>
        request(app).post('/api/orders').set(auth()).set('Idempotency-Key', key).send(payload()),
      ),
    );
    expect(responses.map((r) => r.status)).toEqual([201, 201]);
    expect(responses[0]?.body._id).toBe(responses[1]?.body._id);
    expect((await Product.findById(productId))?.stock).toBe(2);
    expect(await Order.count()).toBe(1);
    expect(
      (
        await request(app)
          .post('/api/orders')
          .set(auth())
          .set('Idempotency-Key', key)
          .send(payload(2))
      ).status,
    ).toBe(409);
  });
  test('AC19: illegal transitions return 409; concurrent cancellation restocks only once', async () => {
    await fixtures(2);
    const created = await request(app).post('/api/orders').set(auth()).send(payload());
    const url = `/api/orders/${created.body._id}/status`;
    expect((await request(app).patch(url).set(auth('staff')).send({ to: 'shipped' })).status).toBe(
      409,
    );
    expect(
      (await request(app).patch(url).set(auth('staff')).send({ to: 'cancelled' })).status,
    ).toBe(403);
    const responses = await Promise.all(
      [0, 1].map(() => request(app).patch(url).set(auth()).send({ to: 'cancelled' })),
    );
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await Product.findById(productId))?.stock).toBe(2);
    expect(await InventoryMovement.count({ type: 'restock' })).toBe(1);
  });
  test('AC20: staff responses contain no prices, customer phone, or revenue', async () => {
    await fixtures();
    const created = await request(app).post('/api/orders').set(auth()).send(payload());
    const response = await request(app).get(`/api/orders/${created.body._id}`).set(auth('staff'));
    expect(response.status).toBe(200);
    expect(response.body.subtotalPaise).toBeUndefined();
    expect(response.body.customerPhone).toBeUndefined();
    expect(response.body.items[0].unitPricePaise).toBeUndefined();
    expect((await request(app).get('/api/dashboard?range=7d').set(auth('staff'))).status).toBe(403);
    const products = await request(app).get('/api/products').set(auth('staff'));
    expect(products.body.items[0].pricePaise).toBeUndefined();
  });
  test('AC21: archived products cannot be ordered but can be restocked on cancellation', async () => {
    await fixtures();
    const created = await request(app).post('/api/orders').set(auth()).send(payload());
    await request(app).delete(`/api/products/${productId}`).set(auth());
    expect((await request(app).post('/api/orders').set(auth()).send(payload())).status).toBe(409);
    expect(
      (
        await request(app)
          .patch(`/api/orders/${created.body._id}/status`)
          .set(auth())
          .send({ to: 'cancelled' })
      ).status,
    ).toBe(200);
    expect((await Product.findById(productId))?.stock).toBe(3);
  });
});


test('existing order sources survive the upgrade and factory buyer orders accept each new source', async () => {
  await fixtures(5);
  await query(`ALTER TABLE orders DROP CONSTRAINT orders_source_check,
    ADD CONSTRAINT orders_channel_check CHECK (channel IN ('instagram','whatsapp','website','other'))`);
  const legacy = await request(app).post('/api/orders').set(auth())
    .send({ ...payload(), channel: 'instagram' }).expect(201);
  await ensureSchema();
  await ensureSchema();
  const saved = await Order.findInShop(legacy.body._id, shopId);
  expect(saved?.channel).toBe('instagram');
  for (const channel of ['purchase_order', 'phone', 'email']) {
    const order = await request(app).post('/api/orders').set(auth())
      .send({ ...payload(), channel }).expect(201);
    expect(order.body.channel).toBe(channel);
  }
});

test('AC43: legacy order codes display and search with the PO prefix without rewriting data', async () => {
  await fixtures();
  const old = await Order.create({
    shopId, code: 'MC-0123', items: [], channel: 'other', customerName: 'Fixture',
    customerPhone: payload().customerPhone, subtotalPaise: 0,
  });
  for (const q of ['PO-0123', old.code]) {
    const list = await request(app).get('/api/orders').query({ q }).set(auth());
    expect(list.body.items[0]).toMatchObject({ _id: old.id, code: 'PO-0123' });
  }
  expect((await Order.findById(old.id))?.code).toBe(old.code);
});

describe('Staff authorization', () => {
  test('AC60: Staff cannot call any Owner-only route or change stored data through it', async () => {
    await fixtures();
    const before = await Product.findById(productId);
    const staff = auth('staff');
    const endpoints = [
      ['create material', request(app).post('/api/products').set(staff)
        .send({ name: 'Demo material', sku: 'DEMO-NEW', pricePaise: 12000 })],
      ['edit material', request(app).patch(`/api/products/${productId}`).set(staff)
        .send({ name: 'Renamed demo material' })],
      ['archive material', request(app).delete(`/api/products/${productId}`).set(staff)],
      ['create order', request(app).post('/api/orders').set(staff).send(payload())],
      ['view reports', request(app).get('/api/dashboard').query({ range: '7d' }).set(staff)],
      ['prepare brief', request(app).post('/api/ai/weekly-brief').set(staff).send({})],
    ] as const;

    for (const [label, call] of endpoints) {
      const response = await call;
      expect({ label, status: response.status, code: response.body.error?.code }).toEqual({
        label, status: 403, code: 'FORBIDDEN',
      });
    }
    expect((await request(app).get('/api/products').set(auth()).expect(200)).body.total).toBe(1);
    expect(await Product.findById(productId)).toEqual(before);
    expect(await Order.count()).toBe(0);
    expect(await InventoryMovement.count()).toBe(0);
    expect(await AiBrief.count()).toBe(0);
    expect(GoogleGenAI).not.toHaveBeenCalled();
  });

  test('AC61: Staff can read scoped operations data, receive stock, pack and ship', async () => {
    await fixtures();
    const staff = auth('staff');
    const me = await request(app).get('/api/me').set(staff).expect(200);
    expect(me.body).toMatchObject({ shopId, role: 'staff' });
    const catalog = await request(app).get('/api/products').set(staff).expect(200);
    expect(catalog.body.items).toHaveLength(1);
    expect(catalog.body.items[0]).toMatchObject({ _id: productId, stock: 3 });
    expect(catalog.body.items[0]).not.toHaveProperty('pricePaise');

    const movements = `/api/products/${productId}/movements`;
    const receipt = await request(app).post(movements).set(staff).send({ qty: 2 }).expect(201);
    expect(receipt.body).toMatchObject({ type: 'receive', qty: 2, balanceAfter: 5 });
    const ledger = await request(app).get(movements).set(staff).expect(200);
    expect(ledger.body.items).toHaveLength(1);
    expect(ledger.body.items[0]).toMatchObject({ _id: receipt.body._id, type: 'receive' });

    const created = await request(app).post('/api/orders').set(auth()).send(payload()).expect(201);
    const id = created.body._id;
    const path = `/api/orders/${id}`;
    const listing = await request(app).get('/api/orders').set(staff).expect(200);
    expect(listing.body.items).toHaveLength(1);
    const detail = await request(app).get(path).set(staff).expect(200);
    const cancel = await request(app).patch(`${path}/status`).set(staff).send({ to: 'cancelled' }).expect(403);
    expect(cancel.body.error.code).toBe('FORBIDDEN');

    const packed = await request(app).patch(`${path}/status`).set(staff).send({ to: 'packed' }).expect(200);
    expect(packed.body.status).toBe('packed');
    expect((await request(app).get('/api/orders').query({ status: 'packed' })
      .set(staff).expect(200)).body.items).toEqual([packed.body]);
    const shipped = await request(app).patch(`${path}/status`).set(staff).send({ to: 'shipped' }).expect(200);
    expect(shipped.body.status).toBe('shipped');
    const deliver = await request(app).patch(`${path}/status`).set(staff).send({ to: 'delivered' }).expect(403);
    expect(deliver.body.error.code).toBe('FORBIDDEN');

    for (const order of [listing.body.items[0], detail.body, packed.body, shipped.body]) {
      expect(order).toMatchObject({ _id: id, items: [{ productId, qty: 1 }] });
      expect(order).not.toHaveProperty('customerPhone');
      expect(order).not.toHaveProperty('subtotalPaise');
      expect(order.items[0]).not.toHaveProperty('unitPricePaise');
    }
    const stored = await Order.findInShop(id, shopId);
    expect(stored?.status).toBe('shipped');
    expect(stored?.statusHistory.map(({ status }) => status)).toEqual(['pending', 'packed', 'shipped']);
    expect((await Product.findById(productId))?.stock).toBe(4);
    expect(await InventoryMovement.count({ productId, type: 'restock' })).toBe(0);
  });

  test('AC62: Staff cannot access another shop’s orders or stock ledger', async () => {
    await fixtures();
    const otherShop = await Shop.create({ name: 'Other demo shop', slug: 'other-demo-shop' });
    const otherProduct = await Product.create({
      shopId: otherShop.id, name: 'Other demo grade', sku: 'OTHER-DEMO', pricePaise: 15000, stock: 8,
    });
    const otherOrder = await Order.create({
      shopId: otherShop.id, code: 'PO-0001', items: [], channel: 'other',
      customerName: 'Synthetic buyer', customerPhone: payload().customerPhone, subtotalPaise: 0,
    });
    const staff = auth('staff');
    const productResponse = await request(app).get('/api/products').set(staff).expect(200);
    expect(productResponse.body.items).toMatchObject([{ _id: productId }]);
    const orderResponse = await request(app).get('/api/orders').set(staff).expect(200);
    expect(orderResponse.body.items).toEqual([]);

    const movements = `/api/products/${otherProduct.id}/movements`;
    const order = `/api/orders/${otherOrder.id}`;
    for (const call of [
      request(app).get(movements).set(staff),
      request(app).get(order).set(staff),
      request(app).patch(`${order}/status`).set(staff).send({ to: 'packed' }),
    ]) {
      const response = await call.expect(404);
      expect(response.body.error.code).toBe('NOT_FOUND');
    }
    const receipt = await request(app).post(movements).set(staff).send({ qty: 2 }).expect(409);
    expect(receipt.body.error.code).toBe('PRODUCT_UNAVAILABLE');
    expect((await Product.findById(otherProduct.id))?.stock).toBe(8);
    expect((await Order.findInShop(otherOrder.id, otherShop.id))?.status).toBe('pending');
    expect(await InventoryMovement.count()).toBe(0);
  });
});

test('AC66: retry after discarding a successful Staff receipt response adds stock only once', async () => {
  await fixtures();
  const path = `/api/products/${productId}/movements`;
  const key = 'd3d3d3d3-1234-4234-8234-d3d3d3d3d3d3';
  const submit = () => request(app).post(path).set(auth('staff'))
    .set('Idempotency-Key', key).send({ qty: 2, note: 'Synthetic receipt' }).expect(201);

  // Commit the request, then discard its response as a client would on connection loss.
  await submit();
  const firstLedger = await request(app).get(path).set(auth('staff')).expect(200);
  expect(firstLedger.body.total).toBe(1);
  expect(firstLedger.body.items[0]).toMatchObject({ type: 'receive', qty: 2, balanceAfter: 5 });

  const retry = await submit();
  expect(retry.body).toEqual(firstLedger.body.items[0]);
  const ledger = await request(app).get(path).set(auth('staff')).expect(200);
  expect(ledger.body.total).toBe(1);
  expect((await Product.findById(productId))?.stock).toBe(5);
});

test('AC67: Staff low-stock search returns active in-shop material at or below its threshold', async () => {
  await fixtures(2);
  const below = await Product.create({
    shopId, name: 'HDPE Blue Regrind', sku: 'HDPE-02', stock: 1, lowStockThreshold: 2, pricePaise: 14000,
  });
  await Product.create({
    shopId, name: 'HDPE Natural Regrind', sku: 'HDPE-03', stock: 3, lowStockThreshold: 2, pricePaise: 14000,
  });
  const archived = await Product.create({
    shopId, name: 'HDPE Archived', sku: 'HDPE-04', stock: 0, lowStockThreshold: 2, pricePaise: 14000,
  });
  await request(app).delete(`/api/products/${archived.id}`).set(auth()).expect(204);
  const otherShop = await Shop.create({ name: 'Other demo shop', slug: 'other-demo-shop' });
  await Product.create({
    shopId: otherShop.id, name: 'HDPE Other', sku: 'HDPE-05', stock: 0, lowStockThreshold: 2, pricePaise: 14000,
  });
  const result = await request(app).get('/api/products').set(auth('staff'))
    .query({ lowStock: true, q: 'hdpe' }).expect(200);

  expect(result.body.total).toBe(2);
  expect(result.body.items.map(({ _id }: { _id: string }) => _id).sort()).toEqual([productId, below.id].sort());
  for (const item of result.body.items) expect(item).not.toHaveProperty('pricePaise');
});
