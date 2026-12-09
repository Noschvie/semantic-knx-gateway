// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasValidLeadingDateTime, isRfc3339DateTime } from '../../src/api/routes/helpers/rfc3339.js';

test('isRfc3339DateTime accepts valid date-times with offset', () => {
    for (const value of [
        '2026-11-01T00:00:00Z',
        '2026-11-01t00:00:00z',
        '2026-11-01T23:59:59+01:00',
        '2026-11-01T00:00:00.1Z',
        '2026-11-01T00:00:00.123456Z',
        '2026-11-01T00:00:00.1234567890123Z',       // any fractional precision
        '2024-02-29T12:00:00-05:30',                // leap year
        '2026-06-30T23:59:60Z',                     // leap second
    ]) {
        assert.equal(isRfc3339DateTime(value), true, value);
    }
});

test('isRfc3339DateTime rejects malformed or impossible values', () => {
    for (const value of [
        '2024-02-30T00:00:00Z',                     // rolled over by Date
        '2023-02-29T00:00:00Z',
        '2026-04-31T10:00:00+02:00',
        '2026-13-01T00:00:00Z',
        '2026-00-10T00:00:00Z',
        '2026-11-00T00:00:00Z',
        '2026-11-01T24:00:00Z',
        '2026-11-01T23:60:00Z',
        '2026-11-01T23:59:61Z',
        '2026-11-01T00:00:00+24:00',
        '2026-11-01T00:00:00',                      // missing offset
        '2026-11-01',
        '2026-11-01T00:00:00.Z',
        undefined,
        20261101,
    ]) {
        assert.equal(isRfc3339DateTime(value), false, String(value));
    }
});

test('hasValidLeadingDateTime rejects impossible leading dates and times only', () => {
    assert.equal(hasValidLeadingDateTime('2024-02-29'), true);
    assert.equal(hasValidLeadingDateTime('2024-02-29T10:00:00'), true);
    assert.equal(hasValidLeadingDateTime('Nov 1 2026'), true);
    assert.equal(hasValidLeadingDateTime('2024-02-30'), false);
    assert.equal(hasValidLeadingDateTime('2024-02-30T10:00:00'), false);
    assert.equal(hasValidLeadingDateTime('2026-11-01T24:00:00Z'), false);
    assert.equal(hasValidLeadingDateTime('2026-11-01 23:60'), false);
    assert.equal(hasValidLeadingDateTime('2026-11-01T23:59:59'), true);
});
