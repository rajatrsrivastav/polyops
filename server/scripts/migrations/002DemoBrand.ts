import { connectDatabase, disconnectDatabase, transaction } from '../../src/db/pool';
import { createLogger } from '../../src/lib/logger';

// Explicit, forward-only upgrade. Preserve auth IDs, credentials, sessions and order history.
export async function migrateDemoBrand() {
  return transaction(async (tx) => {
    const shop = await tx.query(
      "SELECT id FROM shops WHERE slug = 'millet-co' AND is_demo FOR UPDATE",
    );
    const id = shop.rows[0]?.id;
    if (typeof id !== 'string') return false;
    for (const account of ['owner', 'packer-one', 'packer-two']) {
      const previous = account + '@millet.example';
      const next = account + '@polyops.example';
      const members = await tx.query(
        'SELECT auth_user_id FROM users WHERE shop_id = $1 AND email = $2 FOR UPDATE',
        [id, previous],
      );
      if (!members.rows.length) continue;
      const uid = members.rows[0]?.auth_user_id;
      if (members.rows.length !== 1 || typeof uid !== 'string') throw new Error('Ambiguous demo account');
      const changed = await tx.query(
        'UPDATE "user" SET email = $1, "updatedAt" = now() WHERE id = $2 AND email = $3 RETURNING id',
        [next, uid, previous],
      );
      if (changed.rows.length !== 1) throw new Error('Demo account mismatch');
      await tx.query('UPDATE users SET email = $1, updated_at = now() WHERE shop_id = $2 AND auth_user_id = $3', [next, id, uid]);
    }
    await tx.query("UPDATE shops SET slug = 'polyops-demo', updated_at = now() WHERE id = $1 AND is_demo", [id]);
    return true;
  });
}

async function run() {
  if (process.env.CONFIRM_DEMO_MIGRATION !== 'polyops-demo' || !process.env.DATABASE_URL)
    throw new Error('Explicit demo migration confirmation required');
  try {
    await connectDatabase(process.env.DATABASE_URL);
    const changed = await migrateDemoBrand();
    createLogger().info({ changed }, 'Demo identity migration checked');
  } finally {
    await disconnectDatabase();
  }
}

if (require.main === module) void run().catch(() => {
  createLogger().error('Demo migration failed. Verify confirmation, database and identity conflicts.');
  process.exitCode = 1;
});
