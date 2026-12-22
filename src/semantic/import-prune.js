// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Noschvie
// KNX Runtime Engine – https://github.com/Noschvie/semantic-knx-gateway.git

/**
 * Whether a TTL import also removes group addresses that are no longer exported
 * (IMPORT_PRUNE_ENABLED, disabled by default).
 * @returns {boolean}
 */
export function isImportPruneEnabled() {
    return String(process.env.IMPORT_PRUNE_ENABLED ?? 'false').toLowerCase() === 'true';
}
