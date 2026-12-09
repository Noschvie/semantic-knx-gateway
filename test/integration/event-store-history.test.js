// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Runs the history SQL of EventStore against a real PostgreSQL database.
// Skipped unless TEST_DATABASE_URL is set, e.g.
//   TEST_DATABASE_URL=postgres://postgres@localhost:5432/postgres node --test test/integration/
// The test uses a temporary table that shadows knx_events and does not touch
// existing data (pg_temp is searched first).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import { EventStore } from '../../src/storage/event-store.js';

const url = process.env.TEST_DATABASE_URL;

test('EventStore.getHistoryPage keyset-paginates [start, asOf) with microsecond precision',
    { skip: url ? false : 'TEST_DATABASE_URL not set' },
    async(t) => {
        const client = new pg.Client({ connectionString: url });
        await client.connect();
        t.after(() => client.end());

        await client.query(`
            CREATE TEMP TABLE knx_events (
              ts TIMESTAMPTZ NOT NULL, datapoint_id TEXT, ga TEXT NOT NULL,
              source TEXT, event_type TEXT,
              value_bool BOOLEAN, value_float DOUBLE PRECISION, value_int BIGINT, value_text TEXT,
              dpt TEXT, payload JSONB, PRIMARY KEY (ts, ga)
            )`);
        await client.query(`
            INSERT INTO knx_events (ts, datapoint_id, ga, value_int, dpt, payload) VALUES
              ('2026-11-01T00:00:00.000001Z', 'GA-1',  '1/1/1', 1, '5.001', '{}'),
              ('2026-11-01T00:00:00.000001Z', 'ga-1-1-2', '1/1/2', 2, '5.001', '{"importMeta":{}}'),
              ('2026-11-01T00:00:00.000002Z', 'GA-1',  '1/1/1', 3, '5.001', '{}'),
              ('2026-11-01T00:00:00.000002Z', 'GA-2',  '9/9/9', 99, '5.001', '{}'),
              ('2026-10-31T23:59:59.999999Z', 'GA-1',  '1/1/1', -1, '5.001', '{}'),
              ('2026-11-02T00:00:00Z',        'GA-1',  '1/1/1', -2, '5.001', '{}')
        `);

        const store = new EventStore(client);

        const asOf = await store.getHistoryAsOf('2026-11-02T00:00:00+00:00');
        assert.equal(asOf, '2026-11-02T00:00:00.000000Z');
        assert.match(await store.getHistoryAsOf('2999-01-01T00:00:00Z'), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/);

        const common = { datapointIds: ['GA-1', 'ga-1-1-2'], start: '2026-11-01T00:00:00Z', asOf, limit: 2 };
        const page1 = await store.getHistoryPage(common);
        assert.deepEqual(page1.map(r => [r.ts_key, r.ga, r.value_int, r.imported]), [
            ['2026-11-01T00:00:00.000001Z', '1/1/1', '1', false],
            ['2026-11-01T00:00:00.000001Z', '1/1/2', '2', true],
        ]);

        const last = page1[page1.length - 1];
        const page2 = await store.getHistoryPage({ ...common, after: { ts: last.ts_key, ga: last.ga } });
        assert.deepEqual(page2.map(r => [r.ts_key, r.value_int]), [['2026-11-01T00:00:00.000002Z', '3']]);
    });

test('EventStore.storeEvent keeps the first event for an existing (ts, ga)',
    { skip: url ? false : 'TEST_DATABASE_URL not set' },
    async(t) => {
        const client = new pg.Client({ connectionString: url });
        await client.connect();
        t.after(() => client.end());

        await client.query(`
            CREATE TEMP TABLE knx_events (
              ts TIMESTAMPTZ NOT NULL, datapoint_id TEXT, ga TEXT NOT NULL,
              source TEXT, event_type TEXT,
              value_bool BOOLEAN, value_float DOUBLE PRECISION, value_int BIGINT, value_text TEXT,
              dpt TEXT, payload JSONB, PRIMARY KEY (ts, ga)
            )`);

        const store = new EventStore(client);
        const event = { timestamp: '2026-12-09T08:00:00.000Z', datapointId: 'GA-1', ga: '1/2/3', value: 1, dpt: '5.001' };

        assert.equal(await store.storeEvent(event), true);
        assert.equal(await store.storeEvent({ ...event, value: 2 }), false);
        assert.equal(await store.storeEvent({ ...event, ga: '1/2/4', value: 3 }), true);

        const { rows } = await client.query('SELECT ga, value_int FROM knx_events ORDER BY ga');
        assert.deepEqual(rows, [{ ga: '1/2/3', value_int: '1' }, { ga: '1/2/4', value_int: '3' }]);
    });
