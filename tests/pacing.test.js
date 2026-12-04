import test from 'node:test';
import assert from 'node:assert/strict';
import { scanDelay } from '../extension/shared.js';

test('a cheap scan keeps the ordinary wait, and an expensive one is held to a tenth of the page\'s time', () => {
  for (const cost of [0, 0.3, 2, 4]) assert.equal(scanDelay(cost), 40);
  for (const cost of [5, 12, 19, 33, 80]) {
    const wait = scanDelay(cost);
    assert.ok(wait > 40);
    assert.ok(cost / (cost + wait) <= 0.1, `${cost}ms every ${wait}ms is more than a tenth`);
  }
  // One very slow scan cannot leave a page unannotated for long.
  assert.equal(scanDelay(5000), 1000);
});
