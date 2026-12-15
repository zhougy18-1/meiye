import { createHmac } from 'node:crypto';

export const ownerUsername = () => process.env.ADMIN_USERNAME || '13587119431';
export const managerUsername = () => process.env.MANAGER_USERNAME || 'm.77美肤空间';

export function isConfiguredShopAccount(user) {
  if (!user || user.active === false || (user.staff && user.staff.status !== 'ACTIVE')) return false;
  return (user.role === 'ADMIN' && user.username === ownerUsername())
    || (user.role === 'MANAGER' && user.username === managerUsername())
    || (['MANAGER', 'STYLIST', 'CASHIER'].includes(user.role) && !!user.staffId);
}

// A password change invalidates existing access tokens without storing tokens
// or adding a schema field. The HMAC does not expose the password hash in JWT.
export function credentialVersion(user) {
  return createHmac('sha256', process.env.JWT_SECRET).update(`${user.password}:${user.authVersion ?? 0}`).digest('hex');
}
