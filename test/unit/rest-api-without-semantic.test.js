// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Operational endpoints stay available without a TTL file (#101)

import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.OAUTH_CLIENTS = JSON.stringify({
    'test-client': { secret: 'test-secret', allowedGrantTypes: ['client_credentials'], allowedScopes: ['read'] },
});
const { RestAPI } = await import('../../src/api/rest-api.js');

const db = { query: async() => ({ rows: [{ '?column?': 1 }] }) };
const tunnelManager = { isConnected: true, disabled: false, readOnly: false, connectionChangedAt: new Date() };
const JSON_API = { Accept: 'application/vnd.api+json' };

async function withApi(semanticEngine, fn) {
    const api = new RestAPI({}, db, semanticEngine, tunnelManager);
    const server = api.app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        return await fn(async(path, options = {}) => {
            const res = await fetch(base + path, options);
            return { status: res.status, headers: res.headers, json: await res.json() };
        });
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
}

async function getToken(request) {
    const res = await request('/oauth/access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            grant_type: 'client_credentials', client_id: 'test-client', client_secret: 'test-secret', scope: 'read',
        }).toString(),
    });
    assert.equal(res.status, 200);
    return res.json.access_token;
}

const semantic = report => report.checks.find(c => c.name === 'semantic');

test('without semantic engine the operational endpoints answer', async() => {
    await withApi(null, async request => {
        const token = await getToken(request);
        const headers = { ...JSON_API, Authorization: `Bearer ${token}` };

        const health = await request('/api/v2/health', { headers });
        assert.equal(health.status, 200);
        assert.equal(health.json.status, 'degraded');
        assert.deepEqual(semantic(health.json), { name: 'semantic', status: 'warn', detail: 'not loaded' });

        const lean = await request('/health');
        assert.equal(lean.status, 200);
        assert.equal(lean.json.semantic, false);

        const info = await request('/info');
        assert.equal(info.status, 200);
        assert.equal(info.json.features.semanticLayer, false);

        const dbHealth = await request('/api/v2/database/health');
        assert.equal(dbHealth.status, 200);
    });
});

test('without semantic engine everything else answers 503 with CORS headers', async() => {
    await withApi(null, async request => {
        for (const path of ['/api/v2/datapoints', '/api/v2/stats', '/.well-known/knx', '/nothing']) {
            const res = await request(path, { headers: JSON_API });
            assert.equal(res.status, 503, path);
            assert.equal(res.json.errors[0].detail, 'No TTL file was provided at startup');
            assert.equal(res.headers.get('access-control-allow-origin'), '*');
        }
    });
});

test('without semantic engine a malformed JSON body gets a JSON error', async() => {
    await withApi(null, async request => {
        const res = await request('/oauth/access', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{not json',
        });
        assert.equal(res.status, 400);
        assert.equal(res.json.errors[0].status, '400');
    });
});

test('with semantic engine the routes behave as before', async() => {
    await withApi({}, async request => {
        const token = await getToken(request);
        const headers = { ...JSON_API, Authorization: `Bearer ${token}` };

        const health = await request('/api/v2/health', { headers });
        assert.equal(health.status, 200);
        assert.equal(health.json.status, 'healthy');
        assert.equal(semantic(health.json).status, 'ok');

        assert.equal((await request('/health')).json.semantic, true);

        const guarded = await request('/api/v2/datapoints', { headers: JSON_API });
        assert.equal(guarded.status, 401);

        const missing = await request('/nothing', { headers: JSON_API });
        assert.equal(missing.status, 404);
    });
});
