import test from 'node:test';
import assert from 'node:assert/strict';
import { partnerDestination } from '../features/portals/navigation.ts';

test('Both partner roles can return to their own profile and settings after login', () => {
  for (const role of ['CUSTOMER_PORTAL', 'VENDOR_PORTAL']) {
    assert.equal(partnerDestination(role, '/profile'), '/profile');
    assert.equal(partnerDestination(role, '/settings'), '/settings');
    for (const next of ['/users', '/dashboard', '//external.example/profile', 'https://external.example/profile', '/profile/42']) {
      assert.equal(partnerDestination(role, next), '/portal');
    }
  }
});
test('Staff routing is unaffected by partner profile support', () => {
  for (const role of ['OWNER', 'MANAGER', 'EXECUTIVE', 'NEW_STAFF_ROLE']) assert.equal(partnerDestination(role, '/profile'), null);
});
