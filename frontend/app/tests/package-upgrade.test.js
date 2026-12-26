import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePackagePlan, validRedeemQuantity, inactivityTier, definitiveRedeemRejection } from '../src/utils/packageUpgrade.js';
test('plan validation keeps integer limits and exact money precision', () => {
  const form = { name: ' 测试套餐 ', serviceId: 'service1', totalUses: 3, price: '99.00' };
  assert.equal(validatePackagePlan(form), '');
  assert.equal(validatePackagePlan({ ...form, price: '12.50' }), '');
  assert.ok(validatePackagePlan({ ...form, price: '12x50' }));
  for (const totalUses of [0, -1, 1.5, 1001, null]) assert.ok(validatePackagePlan({ ...form, totalUses }));
  for (const price of ['0', '-1', '1.001', 'NaN', '1e2', '']) assert.ok(validatePackagePlan({ ...form, price }));
  assert.ok(validatePackagePlan({ ...form, name: '  ' }));
});
test('quantity accepts exact balance and rejects fractional or excessive deductions', () => {
  assert.equal(validRedeemQuantity(3, 3), true);
  for (const quantity of [0, -1, 1.2, 4, undefined]) assert.equal(validRedeemQuantity(quantity, 3), false);
  assert.equal(validRedeemQuantity(3, undefined), true); // locked unknown-result replay
});
test('ranking colors follow every day boundary', () => {
  for (const [days, expected] of [[0,'normal'],[7,'normal'],[8,'attention'],[30,'attention'],[31,'followup'],[60,'followup'],[61,'risk']]) assert.equal(inactivityTier(days).value, expected);
  assert.equal(inactivityTier(null), null);
});

test('only definitive redemption rejection releases pending request', () => {
  assert.equal(definitiveRedeemRejection({ response: { status: 409, data: { code: 'REDEEM_REJECTED' } } }), true);
  for (const error of [{}, { response: { status: 500 } }, { response: { status: 409, data: { message: 'request mismatch' } } }]) assert.equal(definitiveRedeemRejection(error), false);
});
