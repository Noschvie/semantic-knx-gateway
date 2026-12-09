// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Runs the timeseries SQL of EventStore against a real PostgreSQL database.
// Skipped unless TEST_DATABASE_URL is set (see event-store-history.test.js).
// Uses a temporary table that shadows knx_events.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import { EventStore } from '../../src/storage/event-store.js';

const url = process.env.TEST_DATABASE_URL;

test('EventStore.getTimeseriesPage filters and pages in SQL',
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
        // 30 days old (outside the 24-hour default window) and recent events
        await client.query(`
            INSERT INTO knx_events (ts, datapoint_id, ga, value_int, value_bool, dpt) VALUES
              ('2026-11-01T00:00:00Z',      'GA-1',     '1/1/1', 1,    NULL, '5.001'),
              ('2026-11-01T06:00:00Z',      'ga-1-1-1', '1/1/1', 2,    NULL, '5.001'),
              ('2026-11-01T12:00:00Z',      'GA-1',     '1/1/1', NULL, true, '1.001'),
              ('2026-11-01T12:00:00Z',      'GA-2',     '9/9/9', 99,   NULL, '5.001'),
              ('2026-11-02T00:00:00Z',      'GA-1',     '1/1/1', 4,    NULL, '5.001'),
              (now() - INTERVAL '1 hour',   'GA-1',     '1/1/1', 5,    NULL, '5.001'),
              (now() - INTERVAL '2 days',   'GA-1',     '1/1/1', 6,    NULL, '5.001')
        `);

        const store = new EventStore(client);
        const ids = ['GA-1', 'ga-1-1-1'];
        const range = [
            { operator: 'ge', value: new Date('2026-11-01T00:00:00Z') },
            { operator: 'lt', value: new Date('2026-11-02T00:00:00Z') },
        ];

        const page0 = await store.getTimeseriesPage({ datapointIds: ids, conditions: range, limit: 2, offset: 0 });
        assert.equal(page0.total, 3);
        assert.deepEqual(page0.rows.map(r => [r.timestamp.toISOString(), r.value, r.dpt]), [
            ['2026-11-01T12:00:00.000Z', 'true', '1.001'],
            ['2026-11-01T06:00:00.000Z', '2', '5.001'],
        ]);

        const page1 = await store.getTimeseriesPage({ datapointIds: ids, conditions: range, limit: 2, offset: 2 });
        assert.equal(page1.total, 3);
        assert.deepEqual(page1.rows.map(r => r.value), ['1']);

        const exact = await store.getTimeseriesPage({
            datapointIds: ids,
            conditions: [{ operator: 'eq', value: new Date('2026-11-02T00:00:00Z') }],
            limit: 10,
            offset: 0,
        });
        assert.deepEqual(exact.rows.map(r => r.value), ['4']);

        const gtLe = await store.getTimeseriesPage({
            datapointIds: ids,
            conditions: [
                { operator: 'gt', value: new Date('2026-11-01T00:00:00Z') },
                { operator: 'le', value: new Date('2026-11-02T00:00:00Z') },
            ],
            limit: 10,
            offset: 0,
        });
        assert.deepEqual(gtLe.rows.map(r => r.value), ['4', 'true', '2']);

        const defaultWindow = await store.getTimeseriesPage({ datapointIds: ids, limit: 10, offset: 0 });
        assert.equal(defaultWindow.total, 1);
        assert.deepEqual(defaultWindow.rows.map(r => r.value), ['5']);

        await assert.rejects(
            store.getTimeseriesPage({ datapointIds: ids, conditions: [{ operator: 'ne', value: new Date() }], limit: 1, offset: 0 }),
            /Unsupported timestamp operator/,
        );
    });
