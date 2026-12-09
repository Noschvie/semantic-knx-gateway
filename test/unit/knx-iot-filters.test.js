// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseFilters } from '../../src/api/routes/helpers/knx-iot-filters.js';

test('parseFilters recognizes filter[key] and filter[key][operator]', () => {
    assert.deepEqual(parseFilters({
        'filter[timestamp][ge]': '2026-11-01T00:00:00Z',
        'filter[timestamp][LT]': '2026-11-02T00:00:00Z',
        'filter[meta.@type]': 'DPT_Switch',
        'filter[hasTag]': 'actuator, sensor',
        'page[number]': '1',
    }), [
        { key: 'timestamp', operator: 'ge', values: ['2026-11-01T00:00:00Z'] },
        { key: 'timestamp', operator: 'lt', values: ['2026-11-02T00:00:00Z'] },
        { key: 'meta.@type', operator: 'eq', values: ['DPT_Switch'] },
        { key: 'hasTag', operator: 'eq', values: ['actuator', 'sensor'] },
    ]);
});

test('parseFilters ignores malformed filter parameters', () => {
    assert.deepEqual(parseFilters({
        'filter[]': 'x',
        'filter[a][b][c]': 'x',
        'filterx': 'x',
        'filter[a': 'x',
    }), []);
});
