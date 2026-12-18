// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Noschvie
// KNX Runtime Engine – https://github.com/Noschvie/semantic-knx-gateway.git

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { resolveVersion } from '../../src/utils/version.js';

function packageJson(version) {
    const dir = mkdtempSync(join(tmpdir(), 'version-'));
    const file = join(dir, 'package.json');
    writeFileSync(file, JSON.stringify({ name: 'x', version }));
    return [pathToFileURL(file)];
}

test('the version of the build (APP_VERSION) wins over package.json', () => {
    assert.equal(resolveVersion({ APP_VERSION: '2026.12.18.1' }, packageJson('0.6.0')), '2026.12.18.1');
    assert.equal(resolveVersion({ APP_VERSION: ' development-3292af2 ' }, packageJson('0.6.0')), 'development-3292af2');
});

test('without APP_VERSION, or with a blank one, package.json decides', () => {
    for (const env of [{}, { APP_VERSION: '' }, { APP_VERSION: '   ' }]) {
        assert.equal(resolveVersion(env, packageJson('0.6.0')), '0.6.0', JSON.stringify(env));
    }
});

test('without a readable package.json the version is unknown', () => {
    assert.equal(resolveVersion({}, [new URL('file:///nonexistent/package.json')]), 'unknown');
});
