import { seed } from '../scripts/seed';
import { InventoryMovement, Order, Product, Shop } from '../src/models';
import { reconnectTestDatabase, testDatabaseReadyState } from './setup';
const variables = [
  'DATABASE_URL',
  'DEMO_OWNER_UID',
  'DEMO_STAFF_ONE_UID',
  'DEMO_STAFF_TWO_UID',
  'NODE_ENV',
];
const saved = new Map(variables.map((name) => [name, process.env[name]]));
afterAll(() => {
  for (const name of variables) {
    const value = saved.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});
test('AC31: deterministic demo seed preserves other shops and every stock balance reconciles', async () => {
  process.env.DEMO_OWNER_UID = 'synthetic-owner';
  process.env.DEMO_STAFF_ONE_UID = 'synthetic-staff-one';
  process.env.DEMO_STAFF_TWO_UID = 'synthetic-staff-two';
  const pilot = await Shop.create({ name: 'Synthetic untouched shop', slug: 'untouched' });
  const untouched = await Product.create({
    shopId: pilot._id,
    sku: 'SAFE',
    name: 'Demo untouched',
    pricePaise: 100,
    stock: 0,
  });
  await seed();
  await reconnectTestDatabase();
  const shop = await Shop.findBySlug('polyops-demo');
  expect(shop?.isDemo).toBe(true);
  expect(await Product.countByShop(shop?._id ?? '')).toBe(20);
  expect(await Order.count(shop?._id)).toBe(120);
  const first = await Order.sumSubtotal(shop?._id ?? '');
  for (const product of await Product.findByShop(shop?._id ?? '')) {
    const movements = await InventoryMovement.findByProduct(product._id);
    const balance = movements.reduce(
      (total, movement) => total + (movement.type === 'reserve' ? -movement.qty : movement.qty),
      0,
    );
    expect(product.stock).toBe(balance);
    expect(balance).toBeGreaterThanOrEqual(0);
  }
  await seed({ replaceDemo: true });
  await reconnectTestDatabase();
  expect(await Order.count(shop?._id)).toBe(120);
  const second = await Order.sumSubtotal(shop?._id ?? '');
  expect(first).toEqual(second);
  expect(await Product.findById(untouched._id)).not.toBeNull();
  expect(await Shop.findById(pilot._id)).not.toBeNull();
});
test('AC32: production seed without explicit demo flags is refused before connecting', async () => {
  process.env.DEMO_OWNER_UID = 'synthetic-owner';
  process.env.DEMO_STAFF_ONE_UID = 'synthetic-staff-one';
  process.env.DEMO_STAFF_TWO_UID = 'synthetic-staff-two';
  process.env.NODE_ENV = 'production';
  await expect(seed()).rejects.toThrow('Production seed requires');
  expect(testDatabaseReadyState()).toBe(1);
  process.env.NODE_ENV = saved.get('NODE_ENV') ?? 'test';
});

test('quick demo seed creates a smaller catalog and one week of orders', async () => {
  process.env.DEMO_OWNER_UID = 'synthetic-owner';
  process.env.DEMO_STAFF_ONE_UID = 'synthetic-staff-one';
  process.env.DEMO_STAFF_TWO_UID = 'synthetic-staff-two';
  await Shop.create({ name: 'Previous demo factory', slug: 'polyops-demo', isDemo: true });
  await seed({ quick: true, replaceDemo: true });
  const shop = await Shop.findBySlug('polyops-demo');
  expect(shop?.isDemo).toBe(true);
  expect(shop?.name).toBe('Sahyadri Polymer Works · Pune');
  const materials = await Product.findByShop(shop?._id ?? '');
  expect(materials.map((material) => material.name)).toContain('HDPE Natural Granules');
  expect(await Product.countByShop(shop?._id ?? '')).toBe(8);
  expect(await Order.count(shop?._id ?? '')).toBe(14);
});

test('AC40: quick seed has distinct contacts, multiple lines and both staff queues today', async () => {
  const { listOrders } = await import('../src/services/orders');
  await seed({ quick: true, today: true });
  const shop = await Shop.findBySlug('polyops-demo');
  if (!shop) throw new Error('Missing fixture');
  const actor = { shopId: shop.id, role: 'staff' as const, id: 'staff', authUserId: 'staff' };
  const staff = await listOrders(actor, { page: 1, limit: 20 });
  expect(staff.items.map(o => o.status).sort()).toEqual(['packed', 'pending']);
  expect(staff.items.some(o => o.items.length > 1)).toBe(true);
  const admin = await listOrders({ ...actor, role: 'owner' }, { page: 1, limit: 20 });
  const phones = admin.items.map(o => 'customerPhone' in o ? o.customerPhone : undefined);
  expect(new Set(phones).size).toBe(14);
  for (const phone of phones) expect(phone).toMatch(/^[6-9]\d{9}$/);
  expect(admin.items.every(o => /^PO-\d+$/.test(o.code))).toBe(true);
});

test('AC41: quick demo CLI refuses remote, wrong database and implicit replacement', async () => {
  const original = process.env.DATABASE_URL;
  try {
    for (const address of ['remote.invalid/polyops_demo', 'localhost/main', 'localhost/polyops_demo?host=remote.invalid']) {
      process.env.DATABASE_URL = 'postgres://' + address;
      await expect(seed({ localDemo: true })).rejects.toThrow('dedicated local');
    }
    process.env.DATABASE_URL = 'postgres://localhost/polyops_demo';
    await Shop.create({ name: 'Existing', slug: 'polyops-demo', isDemo: true });
    await expect(seed({ localDemo: true })).rejects.toThrow('--replace-demo');
    expect((await Shop.findBySlug('polyops-demo'))?.name).toBe('Existing');
  } finally {
    if (original === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = original;
  }
});

test('AC49: midnight queues and both roles reconcile a receipt retry, delivery and cancellation', async () => {
  const { query } = await import('../src/db/pool');
  const { dayStart, istDay } = await import('../src/lib/time');
  const { listOrders, createOrder } = await import('../src/services/orders');
  const { changeOrderStatus } = await import('../src/services/orderStatus');
  const { receiveStock } = await import('../src/services/stock');
  const midnight = dayStart(istDay());
  const clock = jest.spyOn(Date, 'now').mockReturnValue(midnight.getTime());
  try {
    await seed({ quick: true, today: true });
  } finally {
    clock.mockRestore();
  }
  const shop = await Shop.findBySlug('polyops-demo');
  if (!shop) throw new Error('Missing demo shop');
  const users = await query('SELECT id, auth_user_id, role FROM users WHERE shop_id = $1', [shop.id]);
  const actor = (role: 'owner' | 'staff') => {
    const row = users.rows.find(user => user.role === role);
    if (!row) throw new Error('Missing demo role');
    return { role, shopId: shop.id, id: String(row.id), authUserId: String(row.auth_user_id) };
  };
  const staff = actor('staff');
  const owner = actor('owner');
  const queue = await listOrders(staff, { page: 1, limit: 20 });
  expect(queue.items.map(item => item.status).sort()).toEqual(['packed', 'pending']);
  for (const order of queue.items) {
    expect(new Date(order.createdAt)).toEqual(midnight);
    expect(order).not.toHaveProperty('customerPhone');
    expect(order.items[0]).not.toHaveProperty('pricePaise');
  }
  const grade = await Product.create({ shopId: shop.id, sku: 'REHEARSE', name: 'Demo grade', pricePaise: 100, stock: 0 });
  for (let i = 0; i < 2; i++) await receiveStock(staff, grade.id, { qty: 10 }, 'rehearsal-receipt');
  const balance = async () => (await Product.findById(grade.id))?.stock;
  expect(await balance()).toBe(10);
  const place = (qty: number) => createOrder(owner, {
    items: [{ productId: grade.id, qty }], channel: 'phone',
    customerName: 'Demo Polymers', customerPhone: '7800000111',
  });
  const first = await place(3);
  expect(await balance()).toBe(7);
  await changeOrderStatus(staff, first.id, 'packed');
  await changeOrderStatus(staff, first.id, 'shipped');
  await expect(changeOrderStatus(staff, first.id, 'delivered')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect((await changeOrderStatus(owner, first.id, 'delivered')).status).toBe('delivered');
  expect(await balance()).toBe(7);
  const second = await place(2);
  expect(await balance()).toBe(5);
  await changeOrderStatus(owner, second.id, 'cancelled');
  expect(await balance()).toBe(7);
});

test('AC68: the quick demo helper refuses a local database containing another tenant', async () => {
  const original = process.env.DATABASE_URL;
  const tenant = await Shop.create({ name: 'Synthetic untouched shop', slug: 'untouched' });
  try {
    process.env.DATABASE_URL = 'postgres://localhost/polyops_demo';
    await expect(seed({ quick: true, localDemo: true, replaceDemo: true }))
      .rejects.toThrow('another tenant');
    expect(await Shop.findById(tenant.id)).toEqual(tenant);
    expect(await Shop.findBySlug('polyops-demo')).toBeNull();
  } finally {
    if (original === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = original;
  }
});
