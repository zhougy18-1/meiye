import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import process from 'node:process';

// MySQL 8 rejects trigger DDL via prepared statements (1295). Use the text
// protocol only on the disposable database checked below, never on a default socket.
export function triggerDDL(sql) {
  const database = new URL(process.env.DATABASE_URL);
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(database.hostname, '127.0.0.1');
  assert.equal(database.port, '13371');
  assert.ok(['/m77_booking_card_test_20261224', '/m77_upgrade_test_20261225'].includes(database.pathname));
  assert.match(sql, /^(CREATE TRIGGER|DROP TRIGGER IF EXISTS) (test_enrollment_audit|upgrade_template_audit_fail|upgrade_quantity_audit_fail)\b/);
  execFileSync(process.env.M77_TEST_MYSQL || 'mysql', [
    '--no-defaults', '--protocol=TCP', '-h', database.hostname, '-P', database.port,
    '-u', decodeURIComponent(database.username), database.pathname.slice(1),
  ], {
    env: { PATH: process.env.PATH, MYSQL_PWD: decodeURIComponent(database.password) },
    input: 'DELIMITER $$\n' + sql + '$$\n',
  });
}
