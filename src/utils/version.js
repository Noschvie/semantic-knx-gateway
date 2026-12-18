// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Noschvie
// KNX Runtime Engine – https://github.com/Noschvie/semantic-knx-gateway.git

import { readFileSync } from 'node:fs';

// Candidates relative to this module: the source tree (src/utils/) and the
// bundled Docker image (server.js next to package.json).
const PACKAGE_JSON_CANDIDATES = [
    new URL('../../package.json', import.meta.url),
    new URL('./package.json', import.meta.url),
];

function readVersion() {
    for (const candidate of PACKAGE_JSON_CANDIDATES) {
        try {
            const { version } = JSON.parse(readFileSync(candidate, 'utf8'));
            if (typeof version === 'string' && version) return version;
        } catch {
            // try next candidate
        }
    }
    return 'unknown';
}

export const VERSION = readVersion();
