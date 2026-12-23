// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Noschvie
// KNX Runtime Engine – https://github.com/Noschvie/semantic-knx-gateway.git

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { EventEmitter } from 'node:events';
import http from 'node:http';

import { CallbackDispatcher } from '../../src/api/routes/subscription-dispatcher.js';
import { stableUuid } from '../../src/api/routes/helpers/knx-iot-uuid.js';

test('callback contains the public UUID and keeps the internal id in meta', async(t) => {
    const received = Promise.withResolvers();
    const server = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (chunk) => { raw += chunk; });
        req.on('end', () => {
            res.end('{}');
            received.resolve({ headers: req.headers, raw });
        });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => {
        server.closeAllConnections();
        server.close();
    });

    const host = `127.0.0.1:${server.address().port}`;
    const logged = Promise.withResolvers();
    const bus = new EventEmitter();
    const lookups = [];
    const dispatcher = new CallbackDispatcher(
        {
            subscribe: (event, listener) => bus.on(event, listener),
            unsubscribe: (event, listener) => bus.off(event, listener),
        },
        {
            findActiveCallbacksByDatapointId: async(id) => {
                lookups.push(id);
                return [{ id: 'sub-1', url: `http://${host}/cb`, secret: 'test-secret' }];
            },
            logDelivery: async(entry) => logged.resolve(entry),
        },
    );
    dispatcher.start();
    t.after(() => dispatcher.stop());

    bus.emit('telegram', {
        datapointId: 'GA-98',
        ga: '1/1/114',
        dpt: '1.001',
        value: true,
        timestamp: '2026-05-29T10:00:00.000Z',
    });

    const { headers, raw } = await received.promise;
    const uuid = stableUuid('GA-98');
    assert.deepEqual(JSON.parse(raw), {
        data: [{
            id: uuid,
            type: 'datapoint',
            links: { self: `/api/v2/datapoints/${uuid}` },
            attributes: { value: 'true', timestamp: '2026-05-29T10:00:00.000Z' },
            meta: { datapointId: 'GA-98', ga: '1/1/114', dpt: '1.001' },
        }],
    });

    // The signature covers the changed body
    const expected = createHmac('sha256', 'test-secret')
        .update(`POST /cb HTTP/1.1\r\n${host}${headers.date}${headers['content-length']}${raw}`)
        .digest('base64');
    assert.equal(headers['x-callback-signature'], expected);

    // Subscription lookup and delivery log keep using the internal id
    assert.deepEqual(lookups, ['GA-98']);
    assert.equal((await logged.promise).datapointId, 'GA-98');
});
