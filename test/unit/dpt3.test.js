// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Noschvie
// KNX Runtime Engine – https://github.com/Noschvie/semantic-knx-gateway.git
//
// DPT 3: relative dimming and blinds control (#148)

import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import WebSocket from 'ws';

import { MessagingWebSocketServer } from '../../src/api/routes/messaging-websocket-server.js';
import { tokenStore } from '../../src/api/routes/oauth-router.js';
import { stableUuid } from '../../src/api/routes/helpers/knx-iot-uuid.js';
import { TelegramDecoder } from '../../src/knx/telegram-decoder.js';
import { TunnelManager } from '../../src/knx/tunnel-manager.js';
import { StateEngine } from '../../src/state/state-engine.js';
import { formatDPTValue } from '../../src/utils/dpt-formatter.js';

const decode = async(rawValue, dpt) =>
    (await new TelegramDecoder().decode({ destination: '1/2/3', rawValue }, dpt));

test('all 16 payloads are decoded to direction and step code', async() => {
    for (let raw = 0; raw < 16; raw++) {
        const expected = { increase: raw >= 8, stepCode: raw % 8 };
        assert.deepEqual((await decode(raw, '3.007')).value, expected, `raw ${raw}`);
        assert.deepEqual((await decode(Buffer.from([raw]), '3.007')).value, expected, `buffer ${raw}`);
    }
});

test('every notation of the DPT is recognized', async() => {
    for (const dpt of ['3.007', 'DPST-3-7', 'dimming', 'controlDimming']) {
        const { value, dpt: normalized } = await decode(9, dpt);
        assert.deepEqual(value, { increase: true, stepCode: 1 }, dpt);
        assert.equal(normalized, '3.007', dpt);
    }
    for (const dpt of ['3.008', 'DPST-3-8', 'blinds', 'controlBlinds']) {
        const { value, dpt: normalized } = await decode(1, dpt);
        assert.deepEqual(value, { increase: false, stepCode: 1 }, dpt);
        assert.equal(normalized, '3.008', dpt);
    }
});

test('structured values without formatted text are shown as JSON', () => {
    const dimming = '{"increase":true,"stepCode":1}';
    assert.equal(formatDPTValue(dimming), dimming);
    assert.equal(formatDPTValue(JSON.parse(dimming)), dimming);
    assert.equal(formatDPTValue('{"hour":8,"formatted":"08:00:00"}'), '08:00:00');
});

test('a WebSocket subscriber receives every telegram, also equal ones', async(t) => {
    // rowCount 0 is the worst case: the history already contains (ts, ga)
    const db = {
        query: async(sql) => (/FROM current_state/.test(sql)
            ? { rows: [{ datapoint_id: 'GA-1', ga: '1/2/3', value: null, dpt: '3.007' }] }
            : { rows: [], rowCount: 0 }),
    };
    const engine = new StateEngine(db);
    engine.datapointMappings.set('1/2/3', { datapointId: 'GA-1', dpt: 'DPST-3-7' });

    const api = new MessagingWebSocketServer(engine, null);
    const server = http.createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    api.start(server);
    t.after(async() => {
        await api.stop();
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    });

    const { token } = tokenStore.createAccessToken('read', 'test-client');
    const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}/messaging/ws`, 'gw.knx.org', {
        headers: { Authorization: `Bearer ${token}` },
    });
    t.after(() => ws.terminate());

    const updates = [];
    const subscribed = Promise.withResolvers();
    const complete = Promise.withResolvers();
    ws.on('error', subscribed.reject);
    ws.on('open', () => ws.send(JSON.stringify({
        action: 'subscribe',
        items: [{ id: stableUuid('GA-1'), type: 'datapoint' }],
    })));
    ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'subscribed') subscribed.resolve();
        if (msg.type === 'update' && updates.push(msg.data[0]) === 4) complete.resolve();
    });
    await subscribed.promise;

    // Start brighter twice, stop twice; as cEMI messages from the tunnel
    const tunnel = new TunnelManager(engine);
    for (const payload of [0x09, 0x09, 0x00, 0x00]) {
        await tunnel.handleIndication({
            cEMIMessage: {
                srcAddress: { get: () => 0x1101 },
                dstAddress: { get: () => (1 << 11) | (2 << 8) | 3 },
                npdu: { isGroupWrite: true, dataValue: Buffer.from([payload]) },
            },
        });
    }
    await complete.promise;

    const start = '{"increase":true,"stepCode":1}';
    const stop = '{"increase":false,"stepCode":0}';
    assert.deepEqual(updates.map(({ attributes }) => attributes.value), [start, start, stop, stop]);
    assert.equal(updates[0].attributes.valueType, 'object');
    assert.deepEqual(updates[0].meta, { datapointId: 'GA-1', ga: '1/2/3', dpt: '3.007' });
});
