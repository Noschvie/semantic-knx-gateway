// SPDX-License-Identifier: AGPL-3.0-or-later
//
// StateEngine.processTelegram(): duplicate and failed event inserts (#90)

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { StateEngine } from '../../src/state/state-engine.js';
import { EventStore } from '../../src/storage/event-store.js';

function createEngine({ storeResult }) {
    const engine = new StateEngine({ query: async() => ({ rows: [] }) });
    const calls = { stored: [], states: [], emitted: [] };

    engine.eventStore = {
        storeEvent: async(event) => {
            calls.stored.push(event);
            if (storeResult instanceof Error) throw storeResult;
            return storeResult;
        },
    };
    engine.stateStore = {
        updateState: async(datapointId, state) => calls.states.push({ datapointId, ...state }),
    };
    engine.eventBus.on('telegram', event => calls.emitted.push(event));
    engine.datapointMappings.set('1/2/3', { datapointId: 'GA-1', dpt: '9.001' });

    return { engine, calls };
}

const LIVE = { timestamp: '2026-12-09T08:00:00.000Z', event: 'GroupValue_Write', source: '1.1.1', ga: '1/2/3', value: 21.5 };
const IMPORTED = { ...LIVE, importMeta: { importedFrom: 'knx-lens', sourceFile: 'a.log' } };

test('stored event updates state and notifies subscribers', async() => {
    const { engine, calls } = createEngine({ storeResult: true });
    assert.deepEqual(await engine.processTelegram(LIVE), { stored: true, duplicate: false });
    assert.equal(calls.states.length, 1);
    assert.equal(calls.emitted.length, 1);
});

test('live telegram with existing (ts, ga) still updates state', async() => {
    const { engine, calls } = createEngine({ storeResult: false });
    assert.deepEqual(await engine.processTelegram(LIVE), { stored: false, duplicate: true });
    assert.equal(calls.states.length, 1);
    assert.equal(calls.states[0].value, 21.5);
    assert.equal(calls.emitted.length, 1);
});

test('re-imported telegram with existing (ts, ga) changes nothing', async() => {
    const { engine, calls } = createEngine({ storeResult: false });
    assert.deepEqual(await engine.processTelegram(IMPORTED), { stored: false, duplicate: true });
    assert.equal(calls.states.length, 0);
    assert.equal(calls.emitted.length, 0);
});

test('failed insert still updates state, then reports the error', async() => {
    const { engine, calls } = createEngine({ storeResult: new Error('connection terminated') });
    await assert.rejects(engine.processTelegram(LIVE), /connection terminated/);
    assert.equal(calls.states.length, 1);
    assert.equal(calls.emitted.length, 1);
});

test('EventStore.storeEvent ignores an existing (ts, ga) and reports it', async() => {
    const queries = [];
    let rowCount = 1;
    const store = new EventStore({
        query: async(sql, params) => {
            queries.push({ sql, params });
            return { rowCount };
        },
    });
    const event = { timestamp: LIVE.timestamp, datapointId: 'GA-1', ga: '1/2/3', value: 21.5, dpt: '9.001' };

    assert.equal(await store.storeEvent(event), true);
    rowCount = 0;
    assert.equal(await store.storeEvent(event), false);
    assert.match(queries[0].sql, /ON CONFLICT DO NOTHING/);
});
