// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Noschvie
// KNX Runtime Engine – https://github.com/Noschvie/semantic-knx-gateway.git

// helpers/knx-iot-uuid.js - Stable UUID generation and pagination

/**
 * Generates a deterministic UUID v5-like ID from a string.
 * Uses a simple hash (no crypto import required).
 * The UUID is stable and immutable for a given input string.
 */
export function stableUuid(input) {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < input.length; i++) {
        const ch = input.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
    h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
    h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);

    const u32a = (h1 >>> 0).toString(16).padStart(8, '0');
    const u32b = (h2 >>> 0).toString(16).padStart(8, '0');

    // UUID format: xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx
    return `${u32a}-${u32b.slice(0, 4)}-4${u32b.slice(4, 7)}-a${u32a.slice(1, 4)}-${u32b}${u32a.slice(0, 4)}`;
}

/**
 * Normalizes page[number] (0-based, default 0) and page[size] (1–1000, default 100).
 * page[number] is capped so that number * size stays a safe integer and can be
 * used as an SQL OFFSET; such pages are beyond any real data and come back empty.
 * @returns {{ number: number, size: number }}
 */
export function parsePage(pageNumber, pageSize) {
    const size   = Math.min(1000, Math.max(1, parseInt(pageSize) || 100));
    const maxNumber = Math.floor(Number.MAX_SAFE_INTEGER / size);
    const number = Math.min(maxNumber, Math.max(0, parseInt(pageNumber) || 0));
    return { number, size };
}

/**
 * Paginates an array using page[number] and page[size] query parameters.
 * @returns {{ items, total, number, size }}
 */
export function paginate(items, pageNumber, pageSize) {
    const { number: num, size } = parsePage(pageNumber, pageSize);
    const total = items.length;
    const start = num * size;
    return { items: items.slice(start, start + size), total, number: num, size };
}
