import { expect } from '@playwright/test';

// Matches the disposable keys in tests/fixture_book.py.
export const writer = 'test-only_writer'.padEnd(43, 'A');
export const reader = 'test-only_reader'.padEnd(43, 'A');
export const headers = { Authorization: `Bearer ${writer}` };

export async function put(api, base, address, scope, tags, fields = {}) {
  const change = { address, scope, tags, version: null, ...fields };
  const response = await api.put(base + '/tags', { headers, data: { changes: [change] } });
  expect(response.ok()).toBe(true);
  return (await response.json()).records[0];
}
