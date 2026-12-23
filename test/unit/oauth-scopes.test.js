// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Noschvie
// KNX Runtime Engine – https://github.com/Noschvie/semantic-knx-gateway.git
//
// Scope validation of POST /oauth/access against allowedScopes

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import express from 'express';

delete process.env.OAUTH_DISABLED;
const client = allowedScopes => ({ secret: 'secret', allowedGrantTypes: ['client_credentials'], allowedScopes });
process.env.OAUTH_CLIENTS = JSON.stringify({
    'read-only': client(['read']),
    'read-write': client(['read', 'write']),
});
const { oauthRouter } = await import('../../src/api/routes/oauth-router.js');
const { bearer } = await import('../../src/api/middleware/oauth-bearer.js');

const SCOPES = ['read', 'write', 'manage', 'delete:database'];
let server;
let base;

before(async() => {
    const app = express();
    app.use('/oauth', oauthRouter());
    for (const scope of SCOPES) app.get(`/${scope}`, bearer(scope), (_req, res) => res.json({}));
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});

after(async() => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
});

async function requestToken(clientId, scope) {
    const res = await fetch(`${base}/oauth/access`, {
        method: 'POST',
        body: new URLSearchParams({
            grant_type: 'client_credentials', client_id: clientId, client_secret: 'secret', scope,
        }),
    });
    return { status: res.status, json: await res.json() };
}

/** Scopes that the token check really accepts. */
async function usableScopes(token) {
    const usable = [];
    for (const scope of SCOPES) {
        const res = await fetch(`${base}/${scope}`, { headers: { Authorization: `Bearer ${token}` } });
        if (res.status === 200) usable.push(scope);
    }
    return usable;
}

for (const scope of ['write', 'read write', 'read,write', 'read, write', ',write', 'x,manage',
    'manage,delete:database', 'read\twrite']) {
    test(`scope ${JSON.stringify(scope)} is rejected for a read-only client`, async() => {
        const res = await requestToken('read-only', scope);
        assert.equal(res.status, 400);
        assert.equal(res.json.error, 'invalid_scope');
        assert.equal(res.json.access_token, undefined);
    });
}

for (const scope of ['read write', 'read,write']) {
    test(`scope ${JSON.stringify(scope)} is granted if every scope is allowed`, async() => {
        const res = await requestToken('read-write', scope);
        assert.equal(res.status, 200);
        assert.equal(res.json.scope, 'read write');
        assert.deepEqual(await usableScopes(res.json.access_token), ['read', 'write']);
    });
}

test('vendor scopes are kept and do not grant standard scopes', async() => {
    const res = await requestToken('read-only', 'read acme:scope');
    assert.equal(res.status, 200);
    assert.equal(res.json.scope, 'read acme:scope');
    assert.deepEqual(await usableScopes(res.json.access_token), ['read']);
});
