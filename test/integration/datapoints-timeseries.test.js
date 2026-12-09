// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { datapointsRouter } from '../../src/api/routes/datapoints.js';
import { tokenStore } from '../../src/api/routes/oauth-router.js';
import { stableUuid } from '../../src/api/routes/helpers/knx-iot-uuid.js';

const DATAPOINT_ID = 'GA-471';
const GA = '2/4/0';
const PUBLIC_ID = stableUuid(DATAPOINT_ID);

function createFakeStateEngine({ rows = [], total = rows.length, hasState = false } = {}) {
    const calls = [];
    return {
        calls,
        getAllStates: async() => (hasState
            ? [{ datapointId: DATAPOINT_ID, ga: GA, dpt: '9.001', value: 1, updatedAt: new Date() }]
            : []),
        getDatapointMappings: async() => [{ datapointId: DATAPOINT_ID, ga: GA, dpt: '9.001' }],
        getTimeseriesPage: async(options) => {
            calls.push(options);
            return { total, rows };
        },
        getHistory: async() => {
            throw new Error('timeseries must not load the in-memory history');
        },
    };
}

async function startServer(t, engine) {
    const app = express();
    app.use('/api/v2/datapoints', datapointsRouter(engine));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => new Promise((resolve, reject) => {
        server.close(error => (error ? reject(error) : resolve()));
    }));
    await once(server, 'listening');

    const { token } = tokenStore.createAccessToken('read', 'timeseries-test');
    const base = `http://127.0.0.1:${server.address().port}/api/v2/datapoints`;

    return async(path) => {
        const response = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${token}` } });
        return { status: response.status, body: await response.json() };
    };
}

test('timeseries passes timestamp filters and paging to SQL', async(t) => {
    const ts = new Date('2026-11-01T10:00:00.000Z');
    const engine = createFakeStateEngine({
        total: 250,
        rows: [
            { timestamp: ts, ga: GA, dpt: '9.001', value: '21.5' },
            { timestamp: ts, ga: GA, dpt: '5.001', value: '42' },
            { timestamp: ts, ga: GA, dpt: '5.001', value: '43', imported: true },
        ],
    });
    const request = await startServer(t, engine);

    const { status, body } = await request(`/${PUBLIC_ID}/timeseries?`
        + 'filter[timestamp][ge]=2026-11-01T00:00:00Z&filter[timestamp][lt]=2026-11-02T00:00:00%2B01:00'
        + '&page[number]=2&page[size]=50');

    assert.equal(status, 200);
    assert.deepEqual(body.meta, { collection: { number: 2, size: 50, total: 250 } });

    assert.equal(engine.calls.length, 1);
    const call = engine.calls[0];
    assert.deepEqual(call.datapointIds, [DATAPOINT_ID, 'ga-2-4-0']);
    assert.equal(call.limit, 50);
    assert.equal(call.offset, 100);
    // RFC 3339 strings are passed through unchanged (no millisecond truncation)
    assert.deepEqual(call.conditions, [
        { operator: 'ge', value: '2026-11-01T00:00:00Z' },
        { operator: 'lt', value: '2026-11-02T00:00:00+01:00' },
    ]);

    // Response format and ids unchanged; DPT at capture only when it differs
    assert.equal(body.data.length, 3);
    assert.equal(body.data[0].id, stableUuid(`${DATAPOINT_ID}-${ts}`));
    assert.equal(body.data[0].type, 'datapoint');
    assert.equal(body.data[0].attributes.timestamp, '2026-11-01T10:00:00.000Z');
    assert.equal(body.data[0].meta, undefined);
    assert.deepEqual(body.data[1].meta, { 'knx:dptAtCapture': '5.001' });
    // knx-lens imports: stored DPT is the mapping at import time, not reported
    assert.equal(body.data[2].meta, undefined);
});

test('timeseries without timestamp filter keeps the 24-hour default and works without current state', async(t) => {
    const engine = createFakeStateEngine({ hasState: false });
    const request = await startServer(t, engine);

    const { status, body } = await request(`/${PUBLIC_ID}/timeseries`);
    assert.equal(status, 200);
    assert.deepEqual(body, { meta: { collection: { number: 0, size: 100, total: 0 } }, data: [] });
    assert.deepEqual(engine.calls[0].conditions, []);
    assert.equal(engine.calls[0].offset, 0);
});

test('timeseries keeps any fractional precision and normalizes timestamps without offset to UTC', async(t) => {
    const engine = createFakeStateEngine();
    const request = await startServer(t, engine);

    const { status } = await request(`/${PUBLIC_ID}/timeseries?filter[timestamp][ge]=2026-11-01T00:00:00.1234567891Z`
        + '&filter[timestamp][lt]=2026-11-02');
    assert.equal(status, 200);
    assert.deepEqual(engine.calls[0].conditions, [
        { operator: 'ge', value: '2026-11-01T00:00:00.1234567891Z' },
        { operator: 'lt', value: '2026-11-02T00:00:00.000Z' },
    ]);
});

test('timeseries rejects invalid timestamp filters', async(t) => {
    const engine = createFakeStateEngine();
    const request = await startServer(t, engine);

    for (const query of [
        'filter[timestamp][ge]=yesterday',
        'filter[timestamp][ne]=2026-11-01T00:00:00Z',
        'filter[timestamp][ge]=2026-11-01T00:00:00Z,2026-11-02T00:00:00Z',
        'filter[timestamp][ge]=2024-02-30T00:00:00Z',
        'filter[timestamp][ge]=2024-02-30',
        'filter[timestamp][lt]=2026-11-01T24:00:00Z',
    ]) {
        const { status, body } = await request(`/${PUBLIC_ID}/timeseries?${query}`);
        assert.equal(status, 400, query);
        assert.equal(body.errors[0].status, '400');
    }
    assert.equal(engine.calls.length, 0);
});

test('timeseries returns 404 for unknown datapoints', async(t) => {
    const engine = createFakeStateEngine();
    const request = await startServer(t, engine);

    const { status } = await request(`/${stableUuid('unknown')}/timeseries`);
    assert.equal(status, 404);
});
