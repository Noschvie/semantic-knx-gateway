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

function readPackageVersion(candidates = PACKAGE_JSON_CANDIDATES) {
    for (const candidate of candidates) {
        try {
            const { version } = JSON.parse(readFileSync(candidate, 'utf8'));
            if (typeof version === 'string' && version) return version;
        } catch {
            // try next candidate
        }
    }
    return 'unknown';
}

/**
 * The version the gateway reports in GET /info and GET /api/v2/health.
 *
 * A Docker image built by the workflow carries the release it was built from
 * in APP_VERSION (e.g. "2026.12.18.1", or "development-3292af2" for a branch
 * build; see the Dockerfile). Without it, as with `npm start`, the version of
 * package.json is used.
 *
 * @param {Record<string, string|undefined>} [env] - Environment (default: process.env)
 * @param {URL[]} [candidates] - package.json files to try
 * @returns {string} The version
 */
export function resolveVersion(env = process.env, candidates = PACKAGE_JSON_CANDIDATES) {
    const fromBuild = env.APP_VERSION?.trim();
    return fromBuild || readPackageVersion(candidates);
}

export const VERSION = resolveVersion();
