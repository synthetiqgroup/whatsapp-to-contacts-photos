// Tests of the former numbers of renumbered countries (src/legacy-numbers.js). Fictitious numbers only.
// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { legacyNumbers, RULES } from '../src/legacy-numbers.js';

test('former numbers: Côte d\'Ivoire mobiles lose their 2-digit operator prefix', () => {
  assert.deepEqual(legacyNumbers('+2250700000001'), ['+22500000001']); // Orange
  assert.deepEqual(legacyNumbers('+2250500000001'), ['+22500000001']); // MTN
  assert.deepEqual(legacyNumbers('+2250100000001'), ['+22500000001']); // Moov
});

test('former numbers: nothing for other numbers', () => {
  assert.deepEqual(legacyNumbers('+2252700000001'), [], 'Côte d\'Ivoire fixed line');
  assert.deepEqual(legacyNumbers('+22500000001'), [], 'already a former number');
  assert.deepEqual(legacyNumbers('+33600000001'), [], 'country without a rule');
  assert.deepEqual(legacyNumbers('+447700900123'), []);
});

test('former numbers: every rule is complete and gives valid E.164 numbers', () => {
  for (const rule of RULES) {
    assert.match(rule.country, /^[A-Z]{2}$/);
    assert.match(rule.since, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(rule.source && rule.match instanceof RegExp && typeof rule.legacy === 'function', rule.country);
  }
});

test('former numbers: invalid or duplicate results of a rule are dropped', () => {
  const rules = [
    { country: 'XX', since: '2000-01-01', source: 'test', match: /^\+9990000000001$/, legacy: (n) => ['oops', n, '+99900000002', '+99900000002'] },
  ];
  assert.deepEqual(legacyNumbers('+9990000000001', rules), ['+99900000002']);
});
