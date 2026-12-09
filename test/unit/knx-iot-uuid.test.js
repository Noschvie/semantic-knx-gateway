// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { paginate, parsePage } from '../../src/api/routes/helpers/knx-iot-uuid.js';

test('parsePage applies defaults and bounds for ordinary values', () => {
    assert.deepEqual(parsePage(undefined, undefined), { number: 0, size: 100 });
    assert.deepEqual(parsePage('3', '50'), { number: 3, size: 50 });
    assert.deepEqual(parsePage('-2', '0'), { number: 0, size: 100 });
    assert.deepEqual(parsePage('abc', '5000'), { number: 0, size: 1000 });
});

test('parsePage keeps number * size a safe integer for oversized page numbers', () => {
    for (const size of ['1', '7', '100', '1000']) {
        for (const rawNumber of [
            String(Number.MAX_SAFE_INTEGER),
            '99999999999999999999999',
            '1'.padEnd(400, '0'),
        ]) {
            const page = parsePage(rawNumber, size);
            assert.ok(Number.isSafeInteger(page.number * page.size),
                `number=${page.number} size=${page.size}`);
            assert.ok(/^\d+$/.test(String(page.number * page.size)));
        }
    }
});

test('paginate returns an empty page for oversized page numbers', () => {
    const result = paginate([1, 2, 3], '99999999999999999999999', '10');
    assert.deepEqual(result.items, []);
    assert.equal(result.total, 3);
});
