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

function micros(isoMillis, extraMicros = 0) {
    // '2026-12-01T00:00:00.000Z' -> '2026-12-01T00:00:00.000xxxZ'
    return `${isoMillis.slice(0, 23)}${String(extraMicros).padStart(3, '0')}Z`;
}

/**
 * In-memory stand-in for knx_events implementing the same keyset contract as
 * EventStore.getHistoryPage(): [start, asOf), ordered by (ts, ga).
 */
function createFakeStateEngine({ now }) {
    const events = [];
    const calls = [];

    return {
        events,
        calls,
        getAllStates: async() => [],                       // no current state
        getDatapointMappings: async() => [{ datapointId: DATAPOINT_ID, ga: GA, dpt: '9.001' }],
        getHistoryAsOf: async(end) => {
            const asOf = Math.min(Date.parse(end), now.getTime());
            return micros(new Date(asOf).toISOString());
        },
        getHistoryPage: async({ datapointIds, start, asOf, after, limit }) => {
            calls.push({ datapointIds, start, asOf, after, limit });
            const startKey = micros(new Date(start).toISOString());
            return events
                .filter(e => datapointIds.includes(e.datapoint_id))
                .filter(e => e.ts_key >= startKey && e.ts_key < asOf)
                .filter(e => !after || e.ts_key > after.ts || (e.ts_key === after.ts && e.ga > after.ga))
                .sort((a, b) => (a.ts_key < b.ts_key ? -1 : a.ts_key > b.ts_key ? 1 : a.ga < b.ga ? -1 : 1))
                .slice(0, limit);
        },
    };
}

function addEvent(engine, { tsKey, ga = GA, datapointId = DATAPOINT_ID, value = 21.5, imported = false }) {
    engine.events.push({
        ts: new Date(tsKey.slice(0, 23) + 'Z'),
        ts_key: tsKey,
        ga,
        datapoint_id: datapointId,
        dpt: '9.001',
        value_bool: null, value_float: value, value_int: null, value_text: null,
        imported,
    });
}

async function startServer(t, engine) {
    const app = express();
    app.use('/api/v2/datapoints', datapointsRouter(engine));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => new Promise((resolve, reject) => {
        server.close(error => (error ? reject(error) : resolve()));
    }));
    await once(server, 'listening');

    const { token } = tokenStore.createAccessToken('read', 'history-events-test');
    const base = `http://127.0.0.1:${server.address().port}/api/v2/datapoints`;

    return async(path, { auth = true } = {}) => {
        const response = await fetch(`${base}${path}`, {
            headers: auth ? { Authorization: `Bearer ${token}` } : {},
        });
        return { status: response.status, body: await response.json().catch(() => null) };
    };
}

function query(params) {
    return '?' + new URLSearchParams(params).toString();
}

test('history-events traverses all events older than 24h without duplicates or gaps', async(t) => {
    const engine = createFakeStateEngine({ now: new Date('2026-12-09T12:00:00Z') });
    const base = Date.parse('2026-11-01T00:00:00Z');

    // 2,501 events, 30 days before "now"; groups of three share a timestamp
    // (datapoint moved between GAs, plus one event under the synthetic id)
    for (let i = 0; i < 2501; i++) {
        const tsKey = micros(new Date(base + Math.floor(i / 3) * 1000).toISOString(), 123);
        const variant = i % 3;
        addEvent(engine, {
            tsKey,
            ga: variant === 0 ? GA : variant === 1 ? '1/1/1' : '0/0/9',
            datapointId: variant === 2 ? 'ga-2-4-0' : DATAPOINT_ID,
            value: i,
        });
    }
    // Outside the requested interval / other datapoint
    addEvent(engine, { tsKey: '2026-10-31T23:59:59.999999Z', value: -1 });
    addEvent(engine, { tsKey: '2026-11-02T00:00:00.000000Z', value: -2 });
    addEvent(engine, { tsKey: '2026-11-01T00:00:01.000123Z', datapointId: 'GA-999', ga: '9/9/9', value: -3 });

    const request = await startServer(t, engine);
    const params = { start: '2026-11-01T00:00:00Z', end: '2026-11-02T00:00:00Z', limit: '1000' };

    const values = [];
    let cursor;
    let pages = 0;
    do {
        const { status, body } = await request(`/${PUBLIC_ID}/history-events${query(cursor ? { ...params, cursor } : params)}`);
        assert.equal(status, 200);
        assert.equal(body.meta.page.limit, 1000);
        assert.equal(body.meta.page.returned, body.data.length);
        assert.equal(body.meta.query.datapointId, PUBLIC_ID);
        values.push(...body.data.map(event => event.attributes.value));
        cursor = body.meta.page.nextCursor;
        pages++;
    } while (cursor);

    assert.equal(pages, 3);
    assert.equal(values.length, 2501);
    assert.deepEqual([...values].sort((a, b) => a - b), Array.from({ length: 2501 }, (_, i) => i));
    assert.deepEqual(engine.calls[0].datapointIds, [DATAPOINT_ID, 'ga-2-4-0']);
    assert.ok(engine.calls.every(call => call.limit === 1001));
});

test('history-events freezes the upper bound for the whole traversal', async(t) => {
    const now = new Date('2026-12-09T12:00:00Z');
    const engine = createFakeStateEngine({ now });
    addEvent(engine, { tsKey: '2026-12-09T11:00:00.000000Z', value: 1 });
    addEvent(engine, { tsKey: '2026-12-09T11:30:00.000000Z', value: 2 });

    const request = await startServer(t, engine);
    const params = { start: '2026-12-09T00:00:00Z', end: '2026-12-10T00:00:00Z', limit: '1' };

    const first = await request(`/${PUBLIC_ID}/history-events${query(params)}`);
    assert.equal(first.status, 200);
    assert.equal(first.body.meta.query.asOf, '2026-12-09T12:00:00.000000Z');
    assert.deepEqual(first.body.data.map(e => e.attributes.value), [1]);

    // A live event arrives while the client is paging
    now.setTime(Date.parse('2026-12-09T12:05:00Z'));
    addEvent(engine, { tsKey: '2026-12-09T12:01:00.000000Z', value: 3 });

    const second = await request(`/${PUBLIC_ID}/history-events${query({ ...params, cursor: first.body.meta.page.nextCursor })}`);
    assert.equal(second.status, 200);
    assert.deepEqual(second.body.data.map(e => e.attributes.value), [2]);
    assert.equal(second.body.meta.page.nextCursor, null);
    assert.equal(second.body.meta.query.asOf, '2026-12-09T12:00:00.000000Z');
});

test('history-events returns an explicit empty result', async(t) => {
    const engine = createFakeStateEngine({ now: new Date('2026-12-09T12:00:00Z') });
    const request = await startServer(t, engine);

    const { status, body } = await request(
        `/${DATAPOINT_ID}/history-events${query({ start: '2026-12-01T00:00:00Z', end: '2026-12-02T00:00:00Z' })}`,
    );
    assert.equal(status, 200);
    assert.deepEqual(body.data, []);
    assert.deepEqual(body.meta.page, { limit: 500, returned: 0, nextCursor: null });
});

test('history-events validates authentication, parameters, cursor and datapoint', async(t) => {
    const engine = createFakeStateEngine({ now: new Date('2026-12-09T12:00:00Z') });
    addEvent(engine, { tsKey: '2026-12-01T01:00:00.000000Z', value: 1 });
    addEvent(engine, { tsKey: '2026-12-01T02:00:00.000000Z', value: 2 });
    const request = await startServer(t, engine);
    const params = { start: '2026-12-01T00:00:00Z', end: '2026-12-02T00:00:00Z', limit: '1' };

    const unauthenticated = await request(`/${PUBLIC_ID}/history-events${query(params)}`, { auth: false });
    assert.equal(unauthenticated.status, 401);

    for (const bad of [
        { end: params.end },
        { ...params, start: '2026-12-01T00:00:00' },
        { ...params, limit: '5000' },
        { ...params, cursor: 'garbage' },
    ]) {
        const { status, body } = await request(`/${PUBLIC_ID}/history-events${query(bad)}`);
        assert.equal(status, 400, JSON.stringify(bad));
        assert.equal(body.errors[0].status, '400');
    }

    const first = await request(`/${PUBLIC_ID}/history-events${query(params)}`);
    const mismatched = await request(`/${PUBLIC_ID}/history-events${query({
        ...params, limit: '2', cursor: first.body.meta.page.nextCursor,
    })}`);
    assert.equal(mismatched.status, 400);

    const missing = await request(`/${stableUuid('unknown')}/history-events${query(params)}`);
    assert.equal(missing.status, 404);
    assert.equal(missing.body.errors[0].status, '404');
});

test('history-events reports storage failures as errors', async(t) => {
    const engine = createFakeStateEngine({ now: new Date('2026-12-09T12:00:00Z') });
    engine.getHistoryPage = async() => {
        throw new Error('connection terminated');
    };
    const request = await startServer(t, engine);

    const { status, body } = await request(
        `/${PUBLIC_ID}/history-events${query({ start: '2026-12-01T00:00:00Z', end: '2026-12-02T00:00:00Z' })}`,
    );
    assert.equal(status, 500);
    assert.equal(body.errors[0].status, '500');
    assert.equal(body.data, undefined);
});
