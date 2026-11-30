import { test } from 'vitest';
import assert from 'node:assert/strict';
import { normalizePhoneNumber, isValidIndianPhoneNumber, formatPhoneNumber, getDigitsOnly } from '../src/core/utils/phoneNumber.ts';
import { getISTDateKey, getISTDayStart, msUntilNextISTMidnight, formatCountdown } from '../src/core/utils/dayBoundary.ts';
import { containsPhoneNumber, containsAbusiveContent } from '../src/core/utils/contentModeration.ts';

for (const phone of ['9876543210', '919876543210', '+91 98765-43210', '9123456789']) {
  test(`phone normalization: ${phone}`, () => {
    const expected = phone === '9123456789' ? '919123456789' : '919876543210';
    assert.equal(normalizePhoneNumber(phone), expected);
    assert.equal(isValidIndianPhoneNumber(phone), true);
  });
}
for (const phone of ['', '123', '123456789012', '91919876543210', 'abc']) {
  test(`reject invalid phone: ${phone}`, () => assert.equal(isValidIndianPhoneNumber(phone), false));
}
test('phone formatting and extraction', () => {
  assert.equal(formatPhoneNumber('9876543210'), '+91 9876543210');
  assert.equal(getDigitsOnly('+919876543210'), '9876543210');
});
test('IST daily reset at UTC 18:30', () => {
  assert.equal(getISTDateKey(new Date('2026-11-30T18:29:59Z')), '2026-11-30');
  assert.equal(getISTDateKey(new Date('2026-11-30T18:30:00Z')), '2026-12-01');
  assert.equal(getISTDayStart(new Date('2026-11-30T18:30:00Z')).toISOString(), '2026-11-30T18:30:00.000Z');
  assert.equal(msUntilNextISTMidnight(new Date('2026-11-30T18:29:59Z')), 1000);
});
test('countdown clamps negative values and pads', () => {
  assert.equal(formatCountdown(-1), '00:00:00');
  assert.equal(formatCountdown(3661000), '01:01:01');
});
for (const message of ['9876543210', '9 8 7 6 5', '९८७६५', 'nine eight seven six five']) {
  test(`moderation blocks contact sharing: ${message}`, () => assert.equal(containsPhoneNumber(message), true));
}
test('ordinary conversation and four digits remain allowed', () => {
  assert.equal(containsPhoneNumber('Meet at 1234'), false);
  assert.equal(containsAbusiveContent('Have a nice day'), false);
  assert.equal(containsAbusiveContent('f*uck'), true);
});
