import fs from 'fs';
import bcrypt from 'bcryptjs';
import { v4 as uuidv4 } from 'uuid';
import { getDb } from './database.js';

async function seed() {
  const db = await getDb();
  const schema = fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
  await db.exec(schema);

  const shopId = 'shop-ramanagara-01';
  await db.run(
    `INSERT OR IGNORE INTO shops (id, code, name, name_kn, address, counter_count)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      shopId,
      'FPS-RMG-01',
      'Fair Price Shop #14 — Ijoor, Ramanagara',
      'ನ್ಯಾಯಬೆಲೆ ಅಂಗಡಿ #14 — ಐಜೂರು, ರಾಮನಗರ',
      'Main Road, Ijoor, Ramanagara, Karnataka',
      1
    ]
  );

  const adminHash = await bcrypt.hash('Admin@1234', 10);
  const opHash = await bcrypt.hash('Operator@1234', 10);

  await db.run(
    `INSERT OR IGNORE INTO users (id, username, password_hash, full_name, role, assigned_shop_id)
     VALUES (?, ?, ?, ?, 'ADMIN', NULL), (?, ?, ?, ?, 'OPERATOR', ?)`,
    [uuidv4(), 'admin', adminHash, 'District System Admin', uuidv4(), 'operator1', opHash, 'Ramesh Kumar (FPS Operator)', shopId]
  );

  console.log('Database seeded! Login: operator1 / Operator@1234 or admin / Admin@1234');
}

seed();
