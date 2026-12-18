// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    HISTORY_DEFAULT_LIMIT,
    HistoryRequestError,
    decodeHistoryCursor,
    encodeHistoryCursor,
    parseHistoryQuery,
    syntheticDatapointId,
    toHistoryEventResource,
    toHistoryValue,
} from '../../src/api/routes/helpers/history-events.js';

const START = '2026-12-01T00:00:00Z';
const END = '2026-12-02T00:00:00+01:00';

test('parseHistoryQuery accepts a valid request and applies the default limit', () => {
    assert.deepEqual(parseHistoryQuery({ start: START, end: END }), {
        start: START, end: END, limit: HISTORY_DEFAULT_LIMIT, cursor: undefined,
    });
    assert.equal(parseHistoryQuery({ start: START, end: END, limit: '1000' }).limit, 1000);
});

test('parseHistoryQuery rejects invalid parameters', () => {
    const invalid = [
        {},
        { start: START },
        { start: '2026-12-01T00:00:00', end: END },          // missing offset
        { start: '2026-12-01', end: END },                   // date only
        { start: 'yesterday', end: END },
        { start: END, end: START },                          // start after end
        { start: START, end: START },                        // empty interval
        { start: START, end: END, limit: '0' },
        { start: START, end: END, limit: '1001' },
        { start: START, end: END, limit: '10.5' },
        { start: START, end: END, limit: 'abc' },
        { start: [START, START], end: END },                 // repeated parameter
        { start: START, end: END, cursor: '' },
        { start: '2024-02-30T00:00:00Z', end: END },        // impossible date
        { start: START, end: '2026-12-01T24:00:00Z' },
    ];
    for (const query of invalid) {
        assert.throws(() => parseHistoryQuery(query), HistoryRequestError, JSON.stringify(query));
    }
});

test('cursor round-trips and is bound to the request', () => {
    const request = { id: 'dp-1', start: START, end: END, limit: 10 };
    const cursor = encodeHistoryCursor({
        ...request,
        asOf: '2026-12-01T23:00:00.000000Z',
        lastTs: '2026-12-01T10:00:00.123456Z',
        lastGa: '1/2/3',
    });

    assert.match(cursor, /^[A-Za-z0-9_-]+$/);
    assert.deepEqual(decodeHistoryCursor(cursor, request), {
        asOf: '2026-12-01T23:00:00.000000Z',
        after: { ts: '2026-12-01T10:00:00.123456Z', ga: '1/2/3' },
    });

    for (const mismatch of [
        { ...request, id: 'dp-2' },
        { ...request, start: '2026-12-01T00:00:01Z' },
        { ...request, end: '2026-12-03T00:00:00Z' },
        { ...request, limit: 11 },
    ]) {
        assert.throws(() => decodeHistoryCursor(cursor, mismatch), HistoryRequestError);
    }
});

test('decodeHistoryCursor rejects malformed cursors', () => {
    const request = { id: 'dp-1', start: START, end: END, limit: 10 };
    const encode = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');
    const valid = {
        v: 1, id: 'dp-1', s: START, e: END, l: 10,
        a: '2026-12-01T23:00:00.000000Z', t: '2026-12-01T10:00:00.123456Z', g: '1/2/3',
    };

    for (const cursor of [
        'not-base64-json',
        encode(null),
        encode({ ...valid, v: 2 }),
        encode({ ...valid, a: '2026-12-01T23:00:00Z' }),         // not microsecond text
        encode({ ...valid, t: '2026-12-01T10:00:00.123456Z\' OR 1=1' }),
        encode({ ...valid, g: '' }),
    ]) {
        assert.throws(() => decodeHistoryCursor(cursor, request), HistoryRequestError, cursor);
    }
});

test('toHistoryValue keeps the stored type', () => {
    const empty = { value_bool: null, value_float: null, value_int: null, value_text: null };
    assert.deepEqual(toHistoryValue({ ...empty, value_bool: false }), { value: false, valueType: 'boolean' });
    assert.deepEqual(toHistoryValue({ ...empty, value_float: 21.4 }), { value: 21.4, valueType: 'number' });
    assert.deepEqual(toHistoryValue({ ...empty, value_int: '0' }), { value: 0, valueType: 'number' });
    assert.deepEqual(toHistoryValue({ ...empty, value_int: '9007199254740993' }),
        { value: '9007199254740993', valueType: 'string' });
    assert.deepEqual(toHistoryValue({ ...empty, value_text: 'on' }), { value: 'on', valueType: 'string' });
    assert.deepEqual(toHistoryValue(empty), { value: null, valueType: null });
});

test('toHistoryEventResource hides the DPT of imported events', () => {
    const row = {
        ts: new Date('2026-12-01T00:15:00.123Z'),
        ts_key: '2026-12-01T00:15:00.123456Z',
        ga: '1/2/3',
        dpt: '9.001',
        value_bool: null, value_float: 21.4, value_int: null, value_text: null,
        imported: false,
    };

    const live = toHistoryEventResource(row);
    assert.equal(live.type, 'history-event');
    assert.deepEqual(live.attributes, {
        timestamp: '2026-12-01T00:15:00.123Z', value: 21.4, valueType: 'number', dptAtCapture: '9.001',
    });
    assert.deepEqual(live.meta, { ga: '1/2/3', imported: false });

    const imported = toHistoryEventResource({ ...row, imported: true });
    assert.equal(imported.attributes.dptAtCapture, null);
    assert.equal(imported.meta.imported, true);

    // Event ids distinguish microseconds and group addresses
    assert.notEqual(live.id, toHistoryEventResource({ ...row, ts_key: '2026-12-01T00:15:00.123457Z' }).id);
    assert.notEqual(live.id, toHistoryEventResource({ ...row, ga: '1/2/4' }).id);
});

test('syntheticDatapointId matches the fallback id format', () => {
    assert.equal(syntheticDatapointId('2/4/0'), 'ga-2-4-0');
    assert.equal(syntheticDatapointId(undefined), null);
});
