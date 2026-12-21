import test from 'node:test';
import assert from 'node:assert/strict';
import { filterEntries, searchEntry } from '../extension/shared.js';

test('the full book finds address, tag, network and source words', () => {
  const one = { address: '0x' + 'ab'.repeat(20), scope: 'eip155:8453', tags: ['Base payroll'], source: 'safe:address-book' };
  const two = { address: '0x' + 'cd'.repeat(20), scope: 'global', tags: ['Treasury'] };
  const entries = [one, two].map(searchEntry);
  for (const query of [one.address.toUpperCase(), 'payroll', 'BASE', 'safe']) {
    assert.deepEqual(filterEntries(entries, query).map(entry => entry.record), [one]);
  }
  assert.deepEqual(filterEntries(entries, 'treasury').map(entry => entry.record), [two]);
  assert.deepEqual(filterEntries(entries, '').map(entry => entry.record), [one, two]);
});

test('a full address cannot lead to another wallet with an address-shaped tag', () => {
  const address = '0x' + 'ab'.repeat(20);
  const wallet = { address, scope: 'global', tags: ['Operations'] };
  const other = { address: '0x' + 'cd'.repeat(20), scope: 'global', tags: [address] };
  const search = records => filterEntries(records.map(searchEntry), address.toUpperCase()).map(entry => entry.record);
  assert.deepEqual(search([other, wallet]), [wallet]);
  assert.deepEqual(search([other]), []);
});

test('a matching alias takes priority over a partial match and over network metadata', () => {
  const address = '0x' + 'af'.repeat(20);
  const entries = [
    { address, scope: 'eip155:8453', tags: ['Accounting'] },
    { address, scope: 'global', tags: ['A base wallet'] },
    { address, scope: 'eip155:1', tags: ['Payroll', 'Base'] },
  ].map(searchEntry);
  assert.deepEqual(filterEntries(entries, ' base ').map(entry => entry.record.scope),
    ['eip155:1', 'global', 'eip155:8453']);
});
