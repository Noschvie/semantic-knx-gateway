// SPDX-License-Identifier: AGPL-3.0-or-later
//
// knx-lens import: dry run predicts the duplicates of the real run (#90).
// Runs against PostgreSQL; skipped unless TEST_DATABASE_URL is set.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import pg from 'pg';
import { KnxLensImporter } from '../../src/import/knx-lens-importer.js';
import { StateEngine } from '../../src/state/state-engine.js';

const url = process.env.TEST_DATABASE_URL;

function line(ts, ga, value) {
    return [ts, '1.1.1', 'Sensor', ga, 'Temperature', value].join(' | ');
}

test('dry run reports the same duplicates as the real import',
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

        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knx-lens-'));
        t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
        fs.writeFileSync(path.join(dir, 'knx_bus.log'), [
            line('2026-12-01 10:00:00.000', '1/2/3', '21.5 °C'),
            line('2026-12-01 10:00:01.000', '1/2/3', '21.6 °C'),
            line('2026-12-01 10:00:01.000', '1/2/3', '21.6 °C'),  // repeated within the log
            line('2026-12-01 10:00:02.000', '1/2/4', '50 %'),
        ].join('\n') + '\n');

        const engine = new StateEngine(client);
        engine.stateStore = { updateState: async() => {} };      // current_state not under test
        const importer = new KnxLensImporter(engine);

        const summary = r => ({
            imported: r.totalImported, duplicates: r.totalDuplicates, skipped: r.totalSkipped,
        });

        // Empty table: dry run and first import agree
        const dry1 = await importer.importFromDirectory(dir, { dryRun: true });
        const run1 = await importer.importFromDirectory(dir);
        assert.deepEqual(summary(dry1), { imported: 3, duplicates: 1, skipped: 0 });
        assert.deepEqual(summary(run1), summary(dry1));

        // Re-import: everything is already stored
        const dry2 = await importer.importFromDirectory(dir, { dryRun: true });
        const run2 = await importer.importFromDirectory(dir);
        assert.deepEqual(summary(dry2), { imported: 0, duplicates: 4, skipped: 0 });
        assert.deepEqual(summary(run2), summary(dry2));

        // With deleteExistingForDay the day is cleared first: no duplicates from the table
        const dry3 = await importer.importFromDirectory(dir, { dryRun: true, deleteExistingForDay: true });
        assert.deepEqual(summary(dry3), { imported: 3, duplicates: 1, skipped: 0 });
        assert.equal(dry3.totalDeleted, 3);

        const { rows } = await client.query('SELECT count(*)::int AS n FROM knx_events');
        assert.equal(rows[0].n, 3);
    });
