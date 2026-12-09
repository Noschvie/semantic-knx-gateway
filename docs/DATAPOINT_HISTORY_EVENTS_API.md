# Datapoint History Events API

Vendor extension (not part of the KNX IoT 3rd Party API specification) for reading the
stored events of a single datapoint over any time range. Designed for the Web GUI
history view (#83).

```http
GET /api/v2/datapoints/{id}/history-events?start=...&end=...&limit=...&cursor=...
Authorization: Bearer <token with scope "read">
```

The spec-defined `GET /api/v2/datapoints/{id}/timeseries` and the older vendor endpoint
`GET /api/v2/datapoints/{id}/history` are unchanged.

## Request

| Parameter | Required | Description |
|-----------|----------|-------------|
| `{id}`    | yes | Public datapoint ID from `GET /api/v2/datapoints` (also accepts the internal datapoint id). |
| `start`   | yes | RFC 3339 timestamp with offset (`Z` or `±hh:mm`), inclusive. |
| `end`     | yes | RFC 3339 timestamp with offset, exclusive. Must be after `start`. |
| `limit`   | no  | Page size, integer `1–1000`, default `500`. |
| `cursor`  | no  | `meta.page.nextCursor` of the previous response. |

The interval is half-open: `[start, end)`. Follow-up requests must repeat `start`, `end`
and `limit` unchanged and add `cursor`; otherwise the server returns `400`.

## Response

```json
{
  "meta": {
    "query": {
      "datapointId": "550e8400-e29b-4abc-a123-123456789abc",
      "start": "2026-12-01T00:00:00Z",
      "end": "2026-12-02T00:00:00Z",
      "asOf": "2026-12-02T00:00:00.000000Z"
    },
    "page": { "limit": 2, "returned": 2, "nextCursor": "eyJ2IjoxLC..." }
  },
  "data": [
    {
      "id": "MjAyNi0xMi0wMVQwMDoxNTowMC4xMjM0NTZafDIvNC8w",
      "type": "history-event",
      "attributes": {
        "timestamp": "2026-12-01T00:15:00.123Z",
        "value": 21.4,
        "valueType": "number",
        "dptAtCapture": "9.001"
      },
      "meta": { "ga": "2/4/0", "imported": false }
    }
  ]
}
```

- Events are returned as stored, in ascending order of `(timestamp, group address)`, without
  interpolation or aggregation. There is no total count and no hidden result limit.
- `value` keeps the stored type: `valueType` is `boolean`, `number`, `string` or `null`
  (no value stored). Integers beyond 2^53 are returned as strings. Values are not
  reinterpreted with the current DPT.
- `dptAtCapture` is the DPT stored with the event at ingestion time. For events imported
  from knx-lens (`meta.imported: true`) it is `null`, because the stored DPT reflects the
  mapping at import time, not necessarily the DPT of the original recording.
- `id` is an opaque, stable identifier derived from the primary key `(ts, ga)` with
  microsecond precision.
- `nextCursor` is `null` on the last page. An empty result is
  `data: []`, `returned: 0`, `nextCursor: null`.
- The datapoint's history includes events stored under its synthetic id
  (`ga-<a>-<b>-<c>`, telegrams received before the mapping existed) and does not require a
  current state.

## Consistency

The first request fixes `asOf = min(end, database now())`; all pages of the traversal
query `[start, asOf)`. Pages are fetched with keyset pagination on `(ts, ga)`, which is the
primary key of `knx_events`. Consequences:

- Events arriving while a client pages through the result (`ts >= asOf`) never shift,
  duplicate or skip results. Ranges with any number of events can be traversed.
- The server keeps no state per traversal; cursors do not expire and work across
  several gateway instances.
- **Not covered:** a knx-lens import of backdated events or a deletion (database purge,
  import with `deleteExistingForDay`) that changes the requested range *while* a client is
  paging. Rows inserted before the current cursor position are not returned; deleted rows
  after it are missing. Start a new traversal after such maintenance operations.

## Errors

Errors use the KNX IoT `errors[]` format (`status`, `title`, `detail`).

| Status | Cause |
|--------|-------|
| `400` | Missing/invalid `start`, `end` or `limit`; invalid cursor; cursor does not match datapoint, `start`, `end` or `limit`. |
| `401` / `403` | Missing or invalid token, missing `read` scope. |
| `404` | Unknown datapoint ID. |
| `500` | Storage failure. No partial data is returned. |

## Example

```bash
URL="$KNX_IOT/datapoints/$DP_ID/history-events"
Q="start=2026-11-01T00:00:00Z&end=2026-12-01T00:00:00Z&limit=1000"
CURSOR=""
while :; do
  RESP=$(curl -s -H "Authorization: Bearer $TOKEN" "$URL?$Q${CURSOR:+&cursor=$CURSOR}")
  echo "$RESP" | jq -c '.data[] | [.attributes.timestamp, .attributes.value]'
  CURSOR=$(echo "$RESP" | jq -r '.meta.page.nextCursor // empty')
  [ -z "$CURSOR" ] && break
done
```

## Tests

```bash
node --test test/unit/history-events.test.js test/integration/datapoints-history-events.test.js
# SQL against a real PostgreSQL/TimescaleDB (uses a temporary table):
TEST_DATABASE_URL=postgres://user:pass@localhost:5432/knx node --test test/integration/event-store-history.test.js
```
