// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Noschvie
// KNX Runtime Engine – https://github.com/Noschvie/semantic-knx-gateway.git

// helpers/rfc3339.js - Strict validation of RFC 3339 timestamps
//
// JavaScript's Date silently rolls impossible calendar dates over
// (2024-02-30 → 2024-03-01), while PostgreSQL rejects them in a
// ::timestamptz cast. Values passed to SQL unchanged must therefore be
// validated field by field.

// date-time with mandatory offset; any number of fractional digits
const RFC3339_DATE_TIME =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/i;

// leading full-date (and optional time) of any other date string
const LEADING_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?(?!\d)/i;

function daysInMonth(year, month) {
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function isValidDate(year, month, day) {
    return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

/**
 * True for an RFC 3339 date-time with offset (`Z` or `±hh:mm`) whose fields
 * form a real calendar date and time. Fractions of any length are accepted;
 * a leap second (:60) is accepted as RFC 3339 allows it.
 */
export function isRfc3339DateTime(value) {
    if (typeof value !== 'string') return false;
    const m = RFC3339_DATE_TIME.exec(value);
    if (!m) return false;

    const [, y, mo, d, h, mi, s, , oh, om] = m;
    if (!isValidDate(Number(y), Number(mo), Number(d))) return false;
    if (Number(h) > 23 || Number(mi) > 59 || Number(s) > 60) return false;
    if (oh !== undefined && (Number(oh) > 23 || Number(om) > 59)) return false;
    return true;
}

/**
 * True when a string does not start with an impossible calendar date or time
 * (e.g. 2024-02-30, 24:00). Strings without a leading YYYY-MM-DD are not judged.
 */
export function hasValidLeadingDateTime(value) {
    if (typeof value !== 'string') return false;
    const m = LEADING_DATE_TIME.exec(value);
    if (!m) return true;

    const [, y, mo, d, h, mi, s] = m;
    if (!isValidDate(Number(y), Number(mo), Number(d))) return false;
    if (h !== undefined && (Number(h) > 23 || Number(mi) > 59)) return false;
    if (s !== undefined && Number(s) > 60) return false;
    return true;
}
