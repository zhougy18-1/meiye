// Run real upgrade SQL against populated pre-upgrade tables in a disposable local database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
const appDir = fileURLToPath(new URL('../../', import.meta.url));
const socket = resolve(appDir, '../../../work/mysql.sock');
const migrations = resolve(appDir, 'prisma/migrations');
const target = '20261225130000_package_snapshots_quantity_appointment_delete';
const scratch = `m77_upgrade_migration_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
assert.match(socket, /package-booking-upgrades\/work\/mysql.sock$/);
assert.match(scratch, /^m77_upgrade_migration_[a-f0-9]{16}$/);
function sql(input, database) {
  return execFileSync('/opt/homebrew/bin/mysql', ['--no-defaults', `--socket=${socket}`, '-uroot', '--default-character-set=utf8mb4', '--batch', '--raw', '--skip-column-names', ...(database ? [database] : [])], { input, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
}
test('populated v1.0.11 migration preserves old business values and backfills snapshots', () => {
  assert.ok(existsSync(socket));
  const tables = ['Member', 'Service', 'PackagePlan', 'PackageHolding', 'PackageUsage', 'Appointment'];
  let created = false;
  try {
    sql(`CREATE DATABASE \`${scratch}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`); created = true;
    const previous = readdirSync(migrations).filter(name => name < target && existsSync(resolve(migrations, name, 'migration.sql'))).sort();
    assert.ok(previous.length >= 20);
    for (const name of previous) sql(readFileSync(resolve(migrations, name, 'migration.sql'), 'utf8'), scratch);
    sql(`
      INSERT INTO Member(id,name,phone,registrationDate) VALUES ('synthetic-member','虚构迁移会员','00000000000','2020-01-02 03:04:05');
      INSERT INTO Service(id,name,standardPrice) VALUES ('synthetic-service-a','虚构原护理',99.99),('synthetic-service-b','虚构停用护理',88.88);
      INSERT INTO PackagePlan(id,name,serviceId,totalUses,price,validDays,active,createdBy) VALUES
        ('synthetic-plan-a','虚构在售模板','synthetic-service-a',10,999.99,365,1,'synthetic-owner'),
        ('synthetic-plan-b','虚构停售模板','synthetic-service-b',20,1234.56,NULL,0,'synthetic-owner');
      INSERT INTO PackageHolding(id,memberId,planId,planName,totalUses,remainingUses,paidAmount,paymentMethod,status,purchasedAt,expiresAt,createdBy,createdByName,requestKey) VALUES
        ('synthetic-holding-active','synthetic-member','synthetic-plan-a','虚构售出旧名称',11,8,888.88,'CASH','ACTIVE','2025-01-02 03:04:05','2030-01-02 03:04:05','synthetic-owner','虚构老板','synthetic-buy-active'),
        ('synthetic-holding-paused','synthetic-member','synthetic-plan-b','虚构暂停权益',22,5,123.45,'OTHER','PAUSED','2025-02-03 04:05:06',NULL,'synthetic-owner','虚构老板','synthetic-buy-paused'),
        ('synthetic-holding-refunded','synthetic-member','synthetic-plan-a','虚构退款权益',12,0,777.77,'CASH','REFUNDED','2025-03-04 05:06:07','2025-04-04 05:06:07','synthetic-owner','虚构老板','synthetic-buy-refunded');
      INSERT INTO PackageUsage(id,holdingId,requestKey,usedAt,usedBy,usedByName,remainingAfter,note,reversedAt) VALUES
        ('synthetic-use-active','synthetic-holding-active','synthetic-use-key','2025-05-06 07:08:09','synthetic-owner','虚构老板',8,'虚构历史扣次',NULL),
        ('synthetic-use-reversed','synthetic-holding-paused','synthetic-reversed-key','2025-06-07 08:09:10','synthetic-owner','虚构老板',5,'虚构已撤销扣次','2025-06-08 08:09:10');
      INSERT INTO Appointment(id,memberId,customerName,customerPhone,appointmentTime,status) VALUES
        ('synthetic-appointment-expired','synthetic-member','虚构预约会员','00000000000','2025-01-02 03:04:05','EXPIRED'),
        ('synthetic-appointment-completed','synthetic-member','虚构预约会员','00000000000','2025-02-03 04:05:06','COMPLETED');
    `, scratch);
    const columns = new Map(tables.map(table => [table, sql(`SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='${scratch}' AND TABLE_NAME='${table}' ORDER BY ORDINAL_POSITION;`).trim().split('\n')]));
    const existingRows = table => sql(`SELECT ${columns.get(table).map(column => `\`${column}\``).join(',')} FROM \`${table}\` ORDER BY id;`, scratch);
    const baseline = new Map(tables.map(table => [table, existingRows(table)]));
    assert.match(baseline.get('PackageHolding'), /888\.88/);
    sql(readFileSync(resolve(migrations, target, 'migration.sql'), 'utf8'), scratch);
    for (const table of tables) assert.equal(existingRows(table), baseline.get(table), `${table}: every existing field stays identical`);
    assert.equal(sql('SELECT id, serviceIdSnapshot, serviceNameSnapshot, planActiveSnapshot FROM PackageHolding ORDER BY id;', scratch).trim(), [
      'synthetic-holding-active\tsynthetic-service-a\t虚构原护理\t1',
      'synthetic-holding-paused\tsynthetic-service-b\t虚构停用护理\t0',
      'synthetic-holding-refunded\tsynthetic-service-a\t虚构原护理\t1',
    ].join('\n'));
    assert.equal(sql('SELECT COUNT(*) FROM PackageUsage WHERE quantity = 1;', scratch).trim(), '2');
    assert.equal(sql('SELECT COUNT(*) FROM PackagePlan WHERE revision = 1;', scratch).trim(), '2');
    assert.equal(sql('SELECT COUNT(*) FROM Appointment WHERE deletedAt IS NULL AND deletedBy IS NULL;', scratch).trim(), '2');
  } finally { if (created) sql(`DROP DATABASE \`${scratch}\`;`); }
  assert.equal(sql(`SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME='${scratch}';`).trim(), '0');
});
