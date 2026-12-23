import { readSeedConfig, SeedConfigError } from './seedConfig';
import { connectDatabase, databaseReadyState, disconnectDatabase, query, transaction, type Sql } from '../src/db/pool';
import { ensureSchema } from '../src/db/schema';
import { Order, Product, Shop, User } from '../src/models';
import { AiBrief, Counter, InventoryMovement } from '../src/models';
import { deleteAuthUser, insertAuthUser } from '../src/services/identity';
import { receiveStock } from '../src/services/stock';
import { createOrder } from '../src/services/orders';
import { changeOrderStatus } from '../src/services/orderStatus';
import { dayStart, istDay } from '../src/lib/time';
import { createLogger } from '../src/lib/logger';
const logger = createLogger();

export async function seed(
  options: { requirePasswords?: boolean; reportProgress?: boolean; quick?: boolean; today?: boolean; localDemo?: boolean; replaceDemo?: boolean } = {},
) {
  const env = readSeedConfig(options.today ? { ...process.env, DEMO_SEED_END_DATE: istDay() } : process.env, options.requirePasswords ?? false);
  if (
    process.env.NODE_ENV === 'production' &&
    !(process.argv.includes('--demo-only') && process.argv.includes('--shop=polyops-demo'))
  )
    throw new Error('Production seed requires --demo-only --shop=polyops-demo');
  if (options.localDemo) {
    const url = new URL(env.DATABASE_URL ?? 'postgres://invalid');
    if (process.env.NODE_ENV === 'production' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      || url.pathname !== '/polyops_demo' || url.search || url.hash)
      throw new Error('demo:seed requires a dedicated local polyops_demo database');
  }
  const opened = databaseReadyState() !== 1;
  const report = (message: string) => {
    if (options.reportProgress) logger.info(message);
  };
  try {
    if (opened) {
      if (!env.DATABASE_URL) throw new Error('DATABASE_URL is required');
      report('Connecting to Postgres for demo seed');
      await connectDatabase(env.DATABASE_URL, { connectionTimeoutMillis: 15000 });
    }
    if (options.localDemo) {
      const schema = await query("SELECT to_regclass('shops') IS NOT NULL AS has_shops");
      if (schema.rows[0]?.has_shops === true) {
        const otherTenant = await query(
          "SELECT 1 FROM shops WHERE slug <> 'polyops-demo' OR is_demo IS NOT TRUE LIMIT 1",
        );
        if (otherTenant.rows.length) throw new Error('The local demo database contains another tenant');
      }
    }
    report('Checking demo shop and database schema');
    await ensureSchema();
    if ((await Shop.findBySlug('millet-co'))?.isDemo)
      throw new Error('Upgrade the legacy demo before seeding');
    const current = await Shop.findBySlug('polyops-demo');
    if (current && !current.isDemo) throw new Error('Refusing to modify a non-demo shop');
    if (current && !options.replaceDemo)
      throw new Error('Existing demo data. Pass --replace-demo to erase and recreate this demo shop.');
    const factory = 'Sahyadri Polymer Works · Pune';
    const shop =
      current ?? (await Shop.create({ name: factory, slug: 'polyops-demo', isDemo: true }));
    if (
      (await User.countOutsideShop(
        [env.DEMO_OWNER_UID, env.DEMO_STAFF_ONE_UID, env.DEMO_STAFF_TWO_UID],
        shop._id,
      )) > 0
    )
      throw new Error('A demo identity belongs to another shop');
    report('Replacing only the synthetic demo shop, including users, sessions, orders and stock');
    const clearDemo = async (tx: Sql) => {
      const locked = await tx.query('SELECT id FROM shops WHERE id = $1 AND is_demo AND slug = $2 FOR UPDATE', [shop._id, 'polyops-demo']);
      if (!locked.rows.length) throw new Error('Demo shop guard failed');
      await tx.query("UPDATE shops SET name = $1, updated_at = now() WHERE id = $2 AND is_demo", [
        factory, shop._id,
      ]);
      await User.deleteByShop(shop._id, tx);
      await Product.deleteByShop(shop._id, tx);
      await Order.deleteByShop(shop._id, tx);
      await InventoryMovement.deleteByShop(shop._id, tx);
      await Counter.deleteByShop(shop._id, tx);
      await AiBrief.deleteByShop(shop._id, tx);
    };
    const identities = [
      {
        id: env.DEMO_OWNER_UID,
        email: 'owner@polyops.example',
        name: 'Factory owner',
        password: env.DEMO_OWNER_PASSWORD,
        role: 'owner' as const,
      },
      {
        id: env.DEMO_STAFF_ONE_UID,
        email: 'packer-one@polyops.example',
        name: 'Dispatch operator one',
        password: env.DEMO_STAFF_ONE_PASSWORD,
        role: 'staff' as const,
      },
      {
        id: env.DEMO_STAFF_TWO_UID,
        email: 'packer-two@polyops.example',
        name: 'Dispatch operator two',
        password: env.DEMO_STAFF_TWO_PASSWORD,
        role: 'staff' as const,
      },
    ];
    const owner = await transaction(async (tx) => {
      for (const identity of identities) {
        const foreign = await tx.query(
          `SELECT a.id FROM "user" a LEFT JOIN users u ON u.auth_user_id = a.id
           WHERE (a.id = $1 OR a.email = $2) AND
             (u.shop_id IS DISTINCT FROM $3 OR a.id <> $1 OR a.email <> $2)`,
          [identity.id, identity.email, shop._id],
        );
        if (foreign.rows.length) throw new Error('Refusing to replace an unrelated identity');
      }
      await clearDemo(tx);
      for (const identity of identities) await deleteAuthUser(tx, identity.id);
      const created = [];
      for (const identity of identities) {
        await insertAuthUser(tx, identity);
        created.push(
          await User.create(
            {
              authUserId: identity.id,
              shopId: shop._id,
              email: identity.email,
              role: identity.role,
            },
            tx,
          ),
        );
      }
      return created[0];
    });
    if (!owner) throw new Error('Demo owner missing');
    const actor = {
      id: owner._id,
      shopId: shop._id,
      role: 'owner' as const,
      authUserId: owner.authUserId,
    };
    const names = [
      'HDPE Natural Granules',
      'PP Black Granules',
      'PET Clear Flakes',
      'LDPE Film Regrind',
      'PP Copolymer Granules',
      'HDPE Blue Regrind',
      'ABS Black Granules',
      'PET Green Flakes',
      'LDPE Natural Granules',
      'LLDPE Film Granules',
      'PP White Regrind',
      'HDPE Black Granules',
      'ABS Natural Regrind',
      'PET Blue Flakes',
      'PP Grey Granules',
      'HIPS White Regrind',
      'HDPE Drum Regrind',
      'PC Clear Regrind',
      'PP Raffia Granules',
      'LDPE Black Granules',
    ];
    const buyers = [
      'Sahyadri Pipeworks, Nashik', 'Kaveri Mouldcraft, Mysuru', 'Aravali Film Mills, Jaipur',
      'Malabar Flexpacks, Kochi', 'Satpura Crates, Indore', 'Narmada Polymould, Vadodara',
      'Konkan Drum Works, Ratnagiri', 'Dakshin Cable Sleeves, Coimbatore',
    ];
    const channels = ['purchase_order', 'phone', 'email'] as const;
    const selectedNames = options.quick ? names.slice(0, 8) : names;
    const days = options.quick ? 7 : 60;
    const totalOrders = days * 2;
    const available: number[] = [];
    const catalog: Awaited<ReturnType<typeof Product.create>>[] = [];
    report(`Creating ${selectedNames.length} demo materials and their opening stock`);
    for (const [index, name] of selectedNames.entries()) {
      const product = await Product.create({
        shopId: shop._id,
        name,
        sku: `POLY-${String(index + 1).padStart(3, '0')}`,
        pricePaise: 12000 + index * 1500,
        lowStockThreshold: 20,
      });
      const opening = index < 3 ? 20 : 500;
      await receiveStock(actor, product.id, {
        qty: opening,
        note: 'Synthetic opening stock',
      });
      available.push(opening);
      catalog.push(product);
    }
    const end = dayStart(env.DEMO_SEED_END_DATE);
    await InventoryMovement.stampShop(shop._id, 'receive', new Date(end.getTime() - days * 86400000));
    report(`Creating ${totalOrders} synthetic orders`);
    for (let day = days - 1; day >= 0; day--) {
      for (let slot = 0; slot < 2; slot++) {
        const index = (day * 7 + slot * 3) % catalog.length;
        const product = catalog[index];
        const serial = day * 2 + slot;
        const customerName = buyers[serial % buyers.length];
        const channel = channels[(day + slot) % channels.length];
        if (!product || !customerName || !channel) throw new Error('Seed fixture missing');
        const items = [];
        for (const i of serial % 3 === 0 ? [index, (index + 1) % catalog.length] : [index]) {
          const grade = catalog[i];
          const remaining = available[i] ?? 0;
          const qty = Math.min(remaining, 1 + ((day + slot + i) % 2));
          if (!grade || !qty) continue;
          items.push({ productId: grade.id, qty });
          available[i] = remaining - qty;
        }
        if (!items.length) throw new Error('Insufficient fixture stock');
        const order = await createOrder(actor, {
          items,
          channel,
          customerName,
          customerPhone: String(7800000000 + serial * 7919 + 137),
        });
        const cancelled = day % 13 === 0 && day > 0;
        let saved = order;
        if (cancelled) {
          saved = await changeOrderStatus(actor, order.id, 'cancelled');
          for (const line of items) {
            const i = catalog.findIndex(grade => grade.id === line.productId);
            available[i] = (available[i] ?? 0) + line.qty;
          }
        }
        else if (day === 0 && slot === 1) saved = await changeOrderStatus(actor, order.id, 'packed');
        else if (day > 0) {
          await changeOrderStatus(actor, order.id, 'packed');
          saved = await changeOrderStatus(actor, order.id, 'shipped');
          if (day > 2) saved = await changeOrderStatus(actor, order.id, 'delivered');
        }
        const planned = end.getTime() - day * 86400000 + (10 + slot * 4) * 3600000;
        const today = day === 0 && env.DEMO_SEED_END_DATE === istDay();
        const at = new Date(today
          ? Math.max(end.getTime(), Math.min(planned, Date.now() - (2 - slot) * 60000)) : planned);
        const eventAt = (n: number) => {
          const timestamp = at.getTime() + n * 60000;
          return new Date(today ? Math.min(Date.now(), timestamp) : timestamp);
        };
        await Order.replaceSchedule(saved._id, shop._id, {
          createdAt: at,
          updatedAt: eventAt(saved.statusHistory.length - 1),
          statusHistory: saved.statusHistory.map((entry, n) => ({
            status: entry.status,
            userId: entry.userId,
            at: eventAt(n),
          })),
        });
        await InventoryMovement.stampOrder(shop._id, saved._id, at);
      }
      const completed = (days - day) * 2;
      if (completed === totalOrders || completed % (options.quick ? 4 : 20) === 0)
        report(`Created ${completed} of ${totalOrders} synthetic orders`);
    }
    report('owner@polyops.example (DEMO_OWNER_PASSWORD), packer-one@polyops.example (DEMO_STAFF_ONE_PASSWORD), packer-two@polyops.example (DEMO_STAFF_TWO_PASSWORD)');
    logger.info(
      {
        shopId: shop._id,
        products: catalog.length,
        orders: await Order.count(shop._id),
      },
      'Synthetic demo seed complete; never report as real usage',
    );
  } finally {
    if (opened) await disconnectDatabase();
  }
}
if (require.main === module)
  void seed({ requirePasswords: true, reportProgress: true, quick: process.argv.includes('--quick'),
    today: process.argv.includes('--today'), localDemo: process.argv.includes('--local-demo'),
    replaceDemo: process.argv.includes('--replace-demo') }).catch((error) => {
    logger.error(
      { errorType: error instanceof Error ? error.name : 'UnknownError', reason: error instanceof SeedConfigError ? error.message : undefined },
      'Demo seed failed. demo:seed requires a dedicated local polyops_demo database with no other tenants. Replacing an existing demo requires --replace-demo.',
    );
    process.exitCode = 1;
  });
