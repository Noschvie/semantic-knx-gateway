// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Noschvie
// KNX Runtime Engine – https://github.com/Noschvie/semantic-knx-gateway.git

/**
 * Splits a scope string into its scopes. Whitespace and commas separate scopes.
 *
 * Used both when a token is issued and when it is checked. The two must never
 * split differently, otherwise a token can carry scopes that were not validated.
 *
 * @param {string|null|undefined} scope
 * @returns {string[]}
 */
export function parseScopes(scope) {
    return (scope ?? '').split(/[\s,]+/).filter(Boolean);
}
