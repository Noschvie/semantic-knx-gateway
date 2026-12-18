// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Runs StatisticsStore.getTopActiveDatapoints against a real PostgreSQL database.
// Skipped unless TEST_DATABASE_URL is set, e.g.
//   TEST_DATABASE_URL=postgres://postgres@localhost:5432/postgres node --test test/integration/
// The test uses temporary tables that shadow the real ones and does not touch
// existing data (pg_temp is searched first).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import { StatisticsStore } from '../../src/storage/statistics-store.js';

const url = process.env.TEST_DATABASE_URL;

test('getTopActiveDatapoints counts a shared group address once per datapoint',
    { skip: url ? false : 'TEST_DATABASE_URL not set' },
    async(t) => {
        const client = new pg.Client({ connectionString: url });
        await client.connect();
        t.after(() => client.end());

        await client.query(`
            CREATE TEMP TABLE knx_events (
              ts TIMESTAMPTZ NOT NULL, datapoint_id TEXT, ga TEXT NOT NULL,
              source TEXT, event_type TEXT, dpt TEXT, PRIMARY KEY (ts, ga)
            )`);
        await client.query(`
            CREATE TEMP TABLE current_state (
              datapoint_id TEXT PRIMARY KEY, ga TEXT, value_decoded TEXT, updated_at TIMESTAMPTZ NOT NULL
            )`);
        await client.query(`
            CREATE TEMP TABLE datapoint_mappings (
              datapoint_id TEXT PRIMARY KEY, ga TEXT NOT NULL, dpt TEXT, name TEXT
            )`);

        // Two datapoints share the group address 1/1/1; 2/2/2 has events but no mapping.
        await client.query(`
            INSERT INTO datapoint_mappings (datapoint_id, ga, dpt, name) VALUES
              ('dp-a', '1/1/1', '1.001', 'Light A'),
              ('dp-b', '1/1/1', '1.001', 'Light B')`);
        await client.query(`
            INSERT INTO current_state (datapoint_id, ga, value_decoded, updated_at) VALUES
              ('dp-a', '1/1/1', 'on',  '2026-12-18T07:00:00Z'),
              ('dp-b', '1/1/1', 'off', '2026-12-18T07:00:00Z')`);
        await client.query(`
            INSERT INTO knx_events (ts, datapoint_id, ga, event_type) VALUES
              ('2026-12-18T06:00:00.001Z', 'dp-a', '1/1/1', 'GroupValue_Write'),
              ('2026-12-18T06:00:00.002Z', 'dp-a', '1/1/1', 'GroupValue_Write'),
              ('2026-12-18T06:00:00.003Z', 'dp-a', '1/1/1', 'GroupValue_Write'),
              ('2026-12-18T06:00:00.004Z', 'dp-b', '1/1/1', 'GroupValue_Write'),
              ('2026-12-18T06:00:00.005Z', NULL,   '2/2/2', 'GroupValue_Write'),
              ('2026-12-18T06:00:00.006Z', NULL,   '2/2/2', 'GroupValue_Write'),
              ('2026-12-17T06:00:00Z',     'dp-b', '1/1/1', 'GroupValue_Write')`);

        const store = new StatisticsStore(client);
        const rows = await store.getTopActiveDatapoints(new Date('2026-12-18T00:00:00Z'), 10);

        assert.deepEqual(
            rows.map(r => [r.datapointId, r.mapped, r.ga, r.eventCount, r.datapointName, r.currentValue]),
            [
                ['dp-a', true, '1/1/1', 3, 'Light A', 'on'],
                [null, false, '2/2/2', 2, null, null],
                ['dp-b', true, '1/1/1', 1, 'Light B', 'off'],
            ],
        );

        const limited = await store.getTopActiveDatapoints(new Date('2026-12-18T00:00:00Z'), 1);
        assert.equal(limited.length, 1);
        assert.equal(limited[0].datapointId, 'dp-a');
    });

test('getTopActiveDatapoints attributes synthetic runtime ids to the mapped datapoint of their group address',
    { skip: url ? false : 'TEST_DATABASE_URL not set' },
    async(t) => {
        const client = new pg.Client({ connectionString: url });
        await client.connect();
        t.after(() => client.end());

        await client.query(`
            CREATE TEMP TABLE knx_events (
              ts TIMESTAMPTZ NOT NULL, datapoint_id TEXT, ga TEXT NOT NULL,
              source TEXT, event_type TEXT, dpt TEXT, PRIMARY KEY (ts, ga)
            )`);
        await client.query(`
            CREATE TEMP TABLE current_state (
              datapoint_id TEXT PRIMARY KEY, ga TEXT, value_decoded TEXT, updated_at TIMESTAMPTZ NOT NULL
            )`);
        await client.query(`
            CREATE TEMP TABLE datapoint_mappings (
              datapoint_id TEXT PRIMARY KEY, ga TEXT NOT NULL, dpt TEXT, name TEXT
            )`);

        // 3/3/3 has exactly one mapping (GA-471); events were stored under the mapping id,
        // under the synthetic runtime id "ga-3-3-3" and without datapoint_id.
        // 1/1/1 is shared by two mappings, so its synthetic events cannot be attributed.
        // 4/4/4 has no mapping at all.
        await client.query(`
            INSERT INTO datapoint_mappings (datapoint_id, ga, dpt, name) VALUES
              ('GA-471', '3/3/3', '9.001', 'Outside temperature'),
              ('dp-a',   '1/1/1', '1.001', 'Light A'),
              ('dp-b',   '1/1/1', '1.001', 'Light B')`);
        await client.query(`
            INSERT INTO current_state (datapoint_id, ga, value_decoded, updated_at) VALUES
              ('ga-3-3-3', '3/3/3', '4.5',  '2026-12-18T07:00:00Z'),
              ('ga-4-4-4', '4/4/4', '12',   '2026-12-18T07:00:00Z')`);
        await client.query(`
            INSERT INTO knx_events (ts, datapoint_id, ga, event_type) VALUES
              ('2026-12-18T06:00:00.001Z', 'GA-471',   '3/3/3', 'GroupValue_Write'),
              ('2026-12-18T06:00:00.002Z', 'ga-3-3-3', '3/3/3', 'GroupValue_Write'),
              ('2026-12-18T06:00:00.003Z', 'ga-3-3-3', '3/3/3', 'GroupValue_Write'),
              ('2026-12-18T06:00:00.004Z', NULL,       '3/3/3', 'GroupValue_Write'),
              ('2026-12-18T06:00:00.005Z', 'ga-1-1-1', '1/1/1', 'GroupValue_Write'),
              ('2026-12-18T06:00:00.006Z', 'ga-1-1-1', '1/1/1', 'GroupValue_Write'),
              ('2026-12-18T06:00:00.007Z', 'ga-1-1-1', '1/1/1', 'GroupValue_Write'),
              ('2026-12-18T06:00:00.008Z', 'ga-4-4-4', '4/4/4', 'GroupValue_Write'),
              ('2026-12-18T06:00:00.009Z', 'ga-4-4-4', '4/4/4', 'GroupValue_Write')`);

        const store = new StatisticsStore(client);
        const rows = await store.getTopActiveDatapoints(new Date('2026-12-18T00:00:00Z'), 10);

        assert.deepEqual(
            rows.map(r => [r.datapointId, r.mapped, r.ga, r.eventCount, r.datapointName, r.currentValue]),
            [
                ['GA-471',   true,  '3/3/3', 4, 'Outside temperature', '4.5'],
                ['ga-1-1-1', false, '1/1/1', 3, null, null],
                ['ga-4-4-4', false, '4/4/4', 2, null, '12'],
            ],
        );
    });
