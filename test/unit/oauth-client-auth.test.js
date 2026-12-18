// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Client authentication of POST /oauth/access (#108)

import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';

const client = secret => ({ secret, allowedGrantTypes: ['client_credentials'], allowedScopes: ['read'] });
process.env.OAUTH_CLIENTS = JSON.stringify({
    'one-colon': client('abc:def'),
    'many-colons': client('a:b:c'),
});
const { oauthRouter } = await import('../../src/api/routes/oauth-router.js');

async function postToken(headers, body) {
    const app = express();
    app.use('/oauth', oauthRouter());
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
        const res = await fetch(`http://127.0.0.1:${server.address().port}/oauth/access`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
            body: new URLSearchParams({ grant_type: 'client_credentials', ...body }).toString(),
        });
        return { status: res.status, json: await res.json() };
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
}

const basic = credentials => ({ Authorization: `Basic ${Buffer.from(credentials).toString('base64')}` });

test('Basic auth accepts a secret containing one colon', async() => {
    const res = await postToken(basic('one-colon:abc:def'));
    assert.equal(res.status, 200);
    assert.equal(res.json.token_type, 'Bearer');
});

test('Basic auth accepts a secret containing several colons', async() => {
    const res = await postToken(basic('many-colons:a:b:c'));
    assert.equal(res.status, 200);
});

test('Basic auth rejects a secret cut at the first colon', async() => {
    const res = await postToken(basic('many-colons:a'));
    assert.equal(res.status, 401);
    assert.equal(res.json.error, 'invalid_client');
});

test('Basic header without a colon is rejected with 401 invalid_client', async() => {
    const res = await postToken(basic('many-colons'));
    assert.equal(res.status, 401);
    assert.equal(res.json.error, 'invalid_client');
});

test('client_id and client_secret in the body keep working', async() => {
    const res = await postToken({}, { client_id: 'many-colons', client_secret: 'a:b:c' });
    assert.equal(res.status, 200);
});
