# Changelog

All notable changes to this project will be documented in this file.

The format is based on "Keep a Changelog" and aims to make it easy for
contributors and users to follow meaningful changes over time.

Unreleased
----------

2026-12-30
----------

### Changed

- **DPT 3 (relative dimming and blinds control) is decoded** — Telegrams of DPT 3.007 and 3.008
  were passed on as a raw number with a warning in the log. They are now decoded to
  `{ "increase": true, "stepCode": 1 }`; `stepCode` 0 means stop. Clients that read the raw
  number must be adapted. Existing history entries are not changed. (#148)
- **GitHub releases contain the changes** — The Create Release workflow uses the section of the
  version in `CHANGELOG.md` as release notes instead of a link only.
- **`main` is the only long-lived branch** — The branch `development` is no longer used. The image
  tag `latest` is the newest release, the new tag `edge` is the current state of `main`. The tags
  `development` and `main` get no more updates; installations that use them must be switched.
  `docker-compose.prod.yml` uses `latest` instead of `development`; `IMAGE_TAG` in `.env` selects
  another tag. (#150)

### Fixed

- **Structured values in the statistics** — Values without a formatted text (DPT 3, DPT 18) are
  shown as JSON text instead of `[object Object]`. (#148)

2026-12-24
----------

### Added

- **Missing relationship routes of the KNX IoT 3rd Party API** — `GET /devices/{id}/location`,
  `GET /devices/{id}/datapoints`, `GET /datapoints/{id}/device`,
  `GET /datapoints/{id}/functions` and `GET /locations/{id}/functions`. Single-item routes
  return `data: null` when there is no assignment. (#120)
  - `/datapoints/{id}/device` returns one device. If a group address is connected to several
    devices, it is the primary one: the device with the lowest individual address.
  - `/devices/{id}/datapoints` returns every connected datapoint, and can therefore return
    more than `/datapoints?filter[deviceId]=…`, which only considers the primary device.
- **Locations link to their functions and devices** — New relationships `locationFunctions`
  and `locationDevices`. (#121)

### Security

- **`env.example` enables the token validation** — It contained `OAUTH_DISABLED=true`, so a
  copied `.env` ran the API without any authentication. New installations now need a token.
  Existing `.env` files are not changed; check the value there. (#143)
- **Warning about disabled OAuth** — At startup the server logs a warning when
  `OAUTH_DISABLED=true`. (#143)
- **The built-in OAuth client is disabled when own clients are defined** — `knx-default-client`
  has all scopes and stayed active next to the clients in `OAUTH_CLIENTS`. **Breaking:** if you
  use it together with own clients, define it in `OAUTH_CLIENTS`. An empty `OAUTH_CLIENTS`
  keeps it active. The scripts accept another client through `OAUTH_CLIENT`. (#141)
- **Warning about insecure OAuth secrets** — At startup the server logs a warning for every
  client whose secret is empty or the publicly known default. (#141)
- **A client could obtain scopes outside its `allowedScopes`** — `POST /oauth/access` split the
  requested scope only at whitespace, the token check also at commas. A request such as
  `scope=read,write` was therefore not checked against `allowedScopes`, but granted both
  scopes, including `manage` and `delete:database`. Both sides now use the same function.
  Comma-separated scopes stay supported and are validated one by one.

### Fixed

- **`lifetime` with several units used only one of them** — `{"hours": 1, "minutes": 30}`,
  the format returned by `GET /subscriptions/{id}`, was stored as 30 minutes. The units are
  now added up. (#132)
- **Links pointed to `/api/v1` or to unfiltered collections** — All `related` links of
  devices, datapoints, functions, locations, installations and the node are now relative to
  the API base (e.g. `/devices/{id}/datapoints`) and lead to existing routes. (#121)
- **OpenAPI base path** — The default of the server variable `path` is `api/v2` instead of
  `api/v1`. (#121)
- **`GET /api/v2/locations/{id}/devices` returned no devices** — The route compared the
  location id with the room name, which never matched. It now reads the stored
  `containsDevice` relationship, so every room returns exactly its devices. Devices
  assigned directly to a floor or a building are linked to it as well. (#119)
- **Rooms with the same name shared devices and group addresses** — `gaCount` of a room
  was keyed by the room name, and two rooms with the same name on one floor got the same
  location id. (#119)
- **A device moved in ETS stayed in its old room** — A TTL import replaces the stored
  relationships within its transaction and removes locations that are no longer part of
  the export. (#119)
- **`GET /api/v2/functions/{id}/location` always returned `null`** — The assignment
  `loc:hasApplicationFunction` of the ETS export is stored as `containsFunction`
  (location → function) and used by the route. Functions without an assignment still
  return `null`. (#122)
- **TTL import ignored nested spaces** — Spaces inside rooms (`loc:hasSpace` /
  `loc:hasRoom` at any depth) and rooms directly below a building that also has floors
  are imported as locations with their devices, functions and group addresses. Cycles
  and duplicate references are ignored. (#125)
- **Deleted devices and functions stayed in the database** — A TTL import now also
  removes `device` and `applicationFunction` resources that are no longer part of the
  export. `groupAddress` resources are removed together with their datapoint mappings,
  only with `IMPORT_PRUNE_ENABLED=true`. (#125)
- **An export without any location wiped the stored relationships** — If the database
  already holds locations, such an import is now skipped completely with a warning; the
  last valid import, including the datapoint mappings, stays active. (#125)
- **Rooms with the same name and without an ETS identifier overwrote each other** — The
  name-based id gets a number when it is already taken (e.g. `BP-2_flur_2`). (#125)
- **`GET /node` did not count HTTP callback subscriptions** — `currentSubscriptions` contained
  only the connected WebSocket clients. It now also includes the active callback
  subscriptions that have not expired. (#136)

### Changed

- **OAuth, health and info endpoints work without a TTL file** — `/oauth`, `/health`, `/info`,
  `/api/v2/health` and `/api/v2/database` now answer even if the semantic layer is not loaded,
  so clients can tell a missing TTL file from an unreachable gateway. All other routes still
  return `503`, now with CORS headers. (#101)
- **The Docker health check probes `/health`** — It used `/.well-known/knx`, which returns `503`
  without a TTL file. If you use your own compose file, adapt the `healthcheck` there. (#101)
- **WebSocket scopes are checked per action** — `/messaging/ws` accepts a token with `read`,
  `write` or `manage`. `subscribe` and `read` need `read` or `manage`, `write` needs `write`.
  A read-only client no longer needs a token that can write to the bus. **Breaking:** a token
  with only `manage` can no longer write over the WebSocket; request `manage write`. (#138)
- **WebSocket connections end with the access token** — The server closes the connection with
  the code `4401` when the token expires. Until now an open connection could still write
  afterwards. **Breaking:** clients must connect and subscribe again with a new token, by
  default every 24 minutes (`OAUTH_ACCESS_TTL`). (#138)
- **HTTP callbacks send the datapoint UUID** — `id` and `links.self` contain the public UUID,
  as in `GET /datapoints` and the subscription request, instead of the internal id.
  **Breaking:** receivers that match on the internal id must read it from
  `meta.datapointId`. `meta` also contains `ga` and `dpt`, as in the WebSocket `update`
  message.
- **`POST` and `PATCH /subscriptions` reject input without effect** — `422` is returned for
  `subscriptionType: "websocket"` (use `subscribe` on `/messaging/ws`), for unknown types and
  for an invalid `lifetime`. **Breaking:** `lifetime` as a string, e.g. `"3600"`, was ignored,
  so the subscription never expired; it must be a number of seconds or an object. Existing
  `websocket` records stay in the database without effect and can be deleted with
  `DELETE /subscriptions/{id}`. (#132)
- **Device relationships follow the specification** — `datapoints` and `location` are now
  `deviceDatapoints` and `deviceLocation`. **Breaking:** the old names are removed without a
  transition period, because their links pointed to `/api/v1` paths that do not exist.
  `deviceLocation` is always present. (#121)
- **The primary device of a group address no longer depends on the export order** — It is the
  connected device with the lowest individual address; devices without an address come last.
  **The result of `filter[deviceId]` and the device in the statistics can change once** with
  the first import after the update. (#120)
- **Location ids are the ETS identifiers** — Buildings, floors and rooms use their
  identifier from the export (e.g. `BP-6`) as id instead of a slug of the names.
  Spaces without an identifier keep a name-based id, prefixed with the id of their
  parent. **The ids and therefore the public UUIDs of practically all locations change
  once** with the first import after the update; only buildings without an identifier,
  and name-based spaces below them, keep their id. Clients that stored a location UUID
  must read it again. (#119)
- **Device attributes follow the specification** — Devices return `individualAddress`,
  `description`, `orderNumber`, `lastModified` and `lastDownloaded` (when the export
  contains them). **Breaking:** `physAddr` is replaced by `individualAddress` and no
  longer returned. (#123)
- **Vendor attributes of devices are namespaced** — `mediaType` and `state` are now
  returned as `core:mediaType` and `core:state`. **Clients reading `mediaType` or
  `state` must switch to the new names.** (#123)
- **Empty device attributes are omitted** — Attributes without information (empty serial
  number, manufacturer, address, …) are no longer returned as `""` or `null`. Only
  `title` is always present. (#123)

2026-12-18.2
------------

### Fixed

- **Docker build fails when the release tags cannot be fetched** — Before, a failing
  tag fetch was ignored, and a release image could report the branch with the short
  commit (e.g. `main-bd6a557`) instead of its release. A repository without release
  tags, such as a fork, still builds with the branch version. (#113)

2026-12-18.1
------------

### Added

- **`fields` for `GET /api/v2/stats/events`** — Optional comma-separated list of the
  parts to compute: `summary`, `hourly`, `byType` (also as repeated parameter). Only the
  queries for the requested parts run, in parallel. With `hourly` but without `summary`,
  `summary` holds only `total_events` (the sum of the hourly counts); the `unique_*`
  members are left out, so the expensive `COUNT(DISTINCT …)` is skipped. Without `fields`
  the response is unchanged. An unknown value is answered with `400` and a JSON:API
  `errors[]` body. The endpoint is now documented under the `vendor-extensions` tag of
  `docs/knxiot_api_openapi.yaml`; it is not part of the KNX IoT 3rd Party API
  specification. (#110)

### Changed

- **The gateway reports the release it runs** — `GET /info` and `GET /api/v2/health`
  report the version the Docker image was built from: the release (e.g. `2026.12.18.1`)
  for a tagged commit, also for the `latest` image of `main`, otherwise the branch with
  the short commit (e.g. `development-3292af2`). The build passes it in as `VERSION`
  (`APP_VERSION` in the container). Without it, as with `npm start`, the version of
  `package.json` is used as before. Release images reported `0.6.0` until now. (#113)
- **Create Release workflow** — The version input is used only through an environment
  variable and validated as a whole value, so a crafted multi-line input cannot inject
  shell commands. (#107)
- **GHCR cleanup workflow** — Untagged versions are deleted only when no kept tagged image
  refers to them and they are older than one hour. Before, deleting them could break the
  per-platform manifests and attestations of multi-arch images. If an image index cannot
  be read, the job stops before deleting anything. (#107)

### Fixed

- **OAuth client secrets containing `:`** — HTTP Basic credentials at `/oauth/access` are
  split at the first colon only (RFC 7617), so a client secret with `:` no longer fails
  with `401 invalid_client`. A header without `:` is rejected. (#108)

2026-12-18
----------

### Added

- **`GET /api/v2/health`** — Vendor endpoint (scope `read`) for the web GUI with individual
  checks `database`, `knx` and `semantic`, each `ok`, `warn` or `error`. The overall status
  is `healthy` (all `ok`), `degraded` (KNX connection or semantic layer not `ok`, including
  a deliberately disabled tunnel or missing TTL file) or `down` (database unreachable).
  The endpoint always answers `200` with the check results, even if the database is down
  (the database check times out after 3 s). `detail` is a fixed text without raw error
  messages. `GET /health` stays lean for Docker health checks. (#98)
- **Public resource ID in `GET /api/v2/stats/top-active`** — Each entry has an `id`
  (the resource ID used by `/api/v2/datapoints/{id}`; `null` for events that cannot be
  attributed to a mapped datapoint). All existing fields are unchanged. (#98)

### Changed

- **Statistics endpoints report failures instead of zeros** — `GET /api/v2/stats`,
  `/stats/events`, `/stats/states` and `/stats/top-active` now answer `500` with a
  JSON:API `errors[]` body (without internal details) when a database query fails.
  Previously they returned `200` with `0`, empty arrays or `N/A`, which looked like an
  installation without events. An empty result now always means "no data". The error is
  logged once, in the route. `StatisticsStore.getAllStats`, `getEventStatistics`,
  `getStateStatistics` and `getTopActiveDatapoints` throw instead of returning
  fallback values. (#98)
- **`version` in `GET /info`** now comes from `package.json` instead of the hard-coded
  `0.1.0`. (#98)

### Fixed

- **`/stats/top-active` counted events twice for a shared group address** — Events were
  joined to `datapoint_mappings` by group address, so two datapoints on the same address
  multiplied the rows and the same address appeared more than once. Events are now
  grouped per datapoint and joined by datapoint ID; the current value is read per
  datapoint. Events stored under a synthetic runtime ID (e.g. `ga-2-4-0`) or without
  datapoint ID are attributed to the mapped datapoint of their group address, as
  `/api/v2/datapoints` does, when exactly one mapping has that address. (#98)

### Notes

- Event retention: the gateway has no automatic retention policy. Events are removed by
  `POST /api/v2/database/purge` and, for the imported day, by
  `POST /api/v2/import/knx-lens` with `deleteExistingForDay: true`. The 31-day daily
  chart works as long as no purge preset shorter than 31 days is used.
- A5.4 (`bucket=hour|day` and `tz` for `/stats/events`) is optional in #98 and not part
  of this change.

2026-12-09
----------

### Fixed

- **Telegrams with an existing timestamp and group address** — A second event with the
  same `(ts, ga)` violated the primary key of `knx_events`; the failed insert was
  rethrown, so the current state was not updated and subscribers were not notified
  for a valid live telegram. Events are now inserted with `ON CONFLICT DO NOTHING`
  (no schema change): the history keeps the first event, a warning is logged, and the
  current state and subscribers are updated. Any other storage error no longer
  prevents the state update either; it is still logged and reported. knx-lens
  re-imports of already stored telegrams change nothing and are counted as
  `duplicates` / `totalDuplicates` in the import result instead of `skipped`. A dry run
  predicts these duplicates with a read-only lookup, taking `deleteExistingForDay` and
  telegrams repeated within the logs into account. (#90)
- **`/timeseries` ignored history older than 24 hours** —
  `GET /api/v2/datapoints/{id}/timeseries` loaded the last 24 hours (up to 100,000
  events) and filtered and paged them in memory, so `filter[timestamp]` ranges outside
  that window always returned an empty collection. Timestamp filters
  (`ge`/`gt`/`le`/`lt`/`eq`) and `page[number]`/`page[size]` are now applied in SQL
  (`EventStore.getTimeseriesPage()`), and `meta.collection.total` counts the requested
  range. Without `filter[timestamp]` the last 24 hours are returned as before. Invalid
  timestamps or operators return `400` instead of being ignored. The DPT at capture is
  read from `knx_events.dpt` instead of one lookup per item. Events stored under the
  synthetic `ga-…` id are included, and history no longer requires a current state.
  Response format and item ids are unchanged. (#88)
- **`/timeseries` review follow-ups** — Count and page are read in one SQL statement,
  so `meta.collection.total` and `data` describe the same snapshot. RFC 3339 filter
  timestamps are passed to SQL unchanged instead of being truncated to milliseconds.
  `knx:dptAtCapture` is no longer reported for events imported from knx-lens, whose
  stored DPT is the mapping at import time (consistent with `history-events`). (#88)
- **Strict timestamp validation** — Impossible calendar dates and times (e.g.
  `2024-02-30`, `24:00`) in `filter[timestamp]` and in `history-events` `start`/`end`
  returned `500`, because JavaScript `Date` rolled them over while PostgreSQL rejected
  them. They now return `400` (`src/api/routes/helpers/rfc3339.js`). RFC 3339 fractions
  of any length are passed to SQL unchanged. (#83, #88)
- **`filter[...]` query parameters were never recognized** — The regular expression in
  `parseFilters()` (`src/api/routes/helpers/knx-iot-filters.js`) contained an empty
  character class and matched no parameter, so all `filter[key]` and
  `filter[key][operator]` parameters were silently ignored on every endpoint using it
  (datapoints, devices, functions, locations, sites, timeseries). Filters now take effect as specified;
  clients that sent filters will receive filtered collections. (#88)

### Added

- **Datapoint history events API** — New vendor endpoint
  `GET /api/v2/datapoints/{id}/history-events?start=&end=&limit=&cursor=` returns the
  stored events of a datapoint for any half-open time range `[start, end)` in ascending
  order, with typed values, `dptAtCapture` and an import flag. Stateless keyset
  pagination on `(ts, ga)` with an opaque cursor; the first request freezes the upper
  bound (`asOf = min(end, now())`), so live events cannot shift results while paging.
  Includes events stored under the synthetic `ga-…` id and does not require a current
  state. See `docs/DATAPOINT_HISTORY_EVENTS_API.md`. (#83)

### Documentation

- **OpenAPI: history-events** — Documented the vendor endpoint
  `GET /datapoints/{datapointId}/history-events` in `docs/knxiot_api_openapi.yaml`
  (tag `vendor-extensions`), so it appears in `/api/v2/openapi.json` and Swagger UI. (#83)

2026-12-07.1
------------

### Changed

- **Release builds Docker images** — The Create Release workflow now starts the
  Docker Build & Push workflow (`workflow_dispatch`) for the release tag, `main` and
  `development`, because pushes with `GITHUB_TOKEN` do not trigger other workflows.
  Release images are tagged with the date version (`v2026.12.07` → `2026.12.07`);
  `type=semver` did not match date versions with leading zeros.
- **Release version check** — The Create Release workflow rejects versions other
  than `vYYYY.MM.DD` / `vYYYY.MM.DD.N` and versions whose tag already exists.

2026-12-07
----------

### Fixed

- **Bulk datapoints response returned `null` values** — `GET /api/v2/datapoints/values`
  fetched the current state rows, but the serializer treated rows without
  `hasCurrentState` as missing state and returned `null` for value and timestamp.
  Rows are now marked as current before serialization, so the bulk endpoint returns
  the stored datapoint values (`src/api/routes/datapoints.js`). Added an integration
  test covering stored `0`, `false` and numeric values. (#84)

### Changed

- Updated project dependencies.

2026-11-30
----------

2026-11-01
----------

### Fixed
- **`filter[deviceId]` returned no datapoints** — `GET /api/v2/datapoints?filter[deviceId]=<uuid>`
  always returned an empty collection because `datapoint_mappings.device_id` was
  never populated: group addresses are mapped via `SemanticMapper.mapGroupAddress()`
  (not `mapDatapoint()`), which did not set a `deviceId`.

  **Resolution:**
  - `SemanticMapper.mapGroupAddress()` now derives the primary linked device from
    the group address' `connectedDevices` (`connectedDevices[0]`) and passes it as
    `deviceId` to `StateEngine.registerDatapoint()`, so `device_id` is persisted for
    every GA that has a connected device.
  - Added `StateEngine.backfillDeviceIds()` (invoked in `SemanticEngine.initialize()`
    after the TTL import), which fills any still-`NULL` `device_id` from the
    `linkedToDevice` relationships. Idempotent (`device_id IS NULL` guard) and safe
    to run on every start.

  **Impact:** `filter[deviceId]` now resolves datapoints per device (verified: a
  device with N linked GAs returns N datapoints). Group addresses without a
  connected device keep `device_id = NULL` (expected).

  **Note:** When a GA is linked to multiple devices, the first entry
  (`connectedDevices[0]`) is chosen as the mapping's primary `device_id`. A GA whose
  primary device differs from a given device will therefore not appear under that
  other device's filter.

- **Missing KNX DPT name mappings caused HTTP 400 on write** — Writing to a
  datapoint whose DPT is expressed as a symbolic ETS name (e.g. `value1Ucount`)
  failed with `400 Bad Request – Unknown or unsupported DPT: value1Ucount`
  because the name was not present in `DPT_NAME_MAP`.

  **Resolution** (`src/utils/dpt-map.js`):
  - Added the missing 1-byte counter names: `value1Ucount` → `5.010`,
    `value1Count` → `6.010`, plus `percentV8` → `6.001`.
  - Added the missing 4-byte counter names: `value4Ucount` → `12.001`,
    `value4Count` → `13.001`.
  - Corrected `valueTempF` from the wrong `9.010` (time) to the standard
    `9.027` (`DPT_Value_Temp_F`).

- **32-bit counter-values decoded as float on write** — `decodeValueForKnx()`
  (`src/api/routes/helpers/knx-iot-dpt.js`) now decodes DPT main groups `12`
  and `13` via `parseInt()` (integer), matching the newly added
  `value4Ucount`/`value4Count` mappings, instead of falling through to the
  generic numeric `default` branch.

- **Callback payloads for DPT 10/11 values no longer serialize as `[object Object]`** — KNX date/time datapoints decoded as objects (e.g. `{ formatted: '2026-10-21' }` or `{ formatted: '14:36:03' }`) were previously converted via `String(value)`, which produced `[object Object]` in outbound callback payloads.

  **Resolution:** `src/api/routes/subscription-dispatcher.js` now serializes callback values defensively and prefers the decoded `formatted` field for structured DPT values, so date and time values are sent as clean strings instead of object placeholders.

  **Impact:** Callback subscribers now receive human-readable date/time values like `2026-10-21` and `14:36:03` for DPT 11.001 / 10.001 datapoints.

### Changed
- **Updated locked npm dependencies** — Refreshed resolved package versions in
  `package-lock.json`, including `knxultimate` 6.3.2, `ws` 8.22.1, ESLint
  10.14.0, and `swagger-ui-dist` 5.34.1. Dependency ranges in `package.json`
  are unchanged.

- **Clearer diagnostics for unknown/unsupported DPTs on write**
  (`src/api/routes/datapoints.js`):
  - `normalizeDpt()` now logs an explicit warning when a symbolic DPT name is
    not found in `DPT_NAME_MAP`, including the offending name and a hint to add
    the mapping in `src/utils/dpt-map.js`.
  - `writeDatapointValue()` enriches the `400 Bad Request` response and log
    entry with the group address and datapoint name and distinguishes an
    unmapped symbolic name from a malformed numeric DPT.

- **Datapoint mapping access moved into the storage layer** — The direct
  `SELECT ... FROM datapoint_mappings` access in the datapoints API route was
  moved behind `StateStore.getDatapointMappings()` / `StateEngine.getDatapointMappings()`.
  This keeps the HTTP layer free of raw DB queries and aligns datapoint mapping
  access with the existing `StateStore` / `EventStore` abstraction pattern.

- **Faster `/stats` and startup statistics** — `knx_events` counts in
  `src/storage/postgres.js` now use `approximate_row_count('knx_events')`
  instead of a full `COUNT(*)` scan. This avoids long delays for the
  dashboard and database startup logging while keeping the value accurate
  enough for operational summaries.

- **TimescaleDB chunk size increased to 7 days** — `knx_events` and `subscription_events` now use a 7-day hypertable chunk interval in `src/storage/postgres.js`, reducing chunk count and planning overhead for high-volume event workloads while keeping the default simple and stable.

2026-10-11
----------

### Fixed
- **Duplicate Datapoints per Group Address** — `GET /api/v2/datapoints` (and
  `/:id`, `/:id/timeseries`) could return two datapoint resources for a single
  group address: the projected one (e.g. `meta.datapointId = "GA-471"`) plus a
  synthetic, derived one (e.g. `ga-2-4-0`). The derived entry originates from a
  telegram processed before its mapping was loaded, so the state engine persisted
  a fallback state under `ga-<a>-<b>-<c>`.

  **Root cause:** The API union keyed datapoints purely by `datapointId`, so the
  synthetic and canonical ids never collapsed onto a single resource, and the
  command path (`PUT /datapoints/values` via resource UUID) and status path
  (WS-Subscribe/Read via `meta.datapointId`) could resolve to different datapoints.

  **Resolution (API-only, no database changes):**
  - **API canonicalization** (`src/api/routes/datapoints.js`): Extracted the
    duplicated union logic into a shared `buildDatapointUnion()` helper. When a
    projected mapping exists for a GA, runtime states are canonicalized onto the
    mapping's `datapointId` so a GA now yields **exactly one** resource (the last
    known value is preserved under the canonical id).
  - **Conflict resolution:** When multiple states collapse onto the same
    canonical key, the one with the newest `updatedAt` wins (also fixes a latent
    "oldest wins" overwriting in the union map).

  **Impact:**
  - ✅ `filter[ga]=<GA>` now returns a single, canonical datapoint.
  - ✅ Command and status paths resolve to the same datapoint: writes resolve the
    UUID against `datapoint_mappings`, and telegrams are emitted under the
    canonical `datapointId`.
  - ✅ No database migration required. A pre-existing synthetic `current_state`
    row remains as harmless, API-invisible data and is superseded once the
    canonical datapoint has a newer value.

- **Stale duplicate datapoints after GA re-assignment / removal in ETS** — Two
  further duplicate-per-GA classes are now handled:
  - **GA drift:** When a datapoint is moved to a new group address in ETS, the
    persisted `current_state` kept its old `ga`, so the datapoint appeared under
    the old GA in the API (and command/status paths diverged).
    `StateEngine.registerDatapoint()` now updates `current_state.ga` when a
    datapoint's GA changes, and a new startup step
    `StateEngine.reconcileStateGaDrift()` (Phase 3b, in `src/index.js`) aligns any
    already-drifted rows in bulk (value-preserving; only the `ga` column is
    corrected).
  - **Orphaned mappings:** `datapoint_mappings` was never cleaned on import, so a
    datapoint removed from ETS (or moved off a GA) left a stale mapping — a
    second, obsolete datapoint for that GA. `SemanticMapper.pruneOrphanedMappings()`
    now removes mappings (and their `current_state`) whose datapointId was not
    part of the latest TTL import. It is **opt-in** via `IMPORT_PRUNE_ENABLED`
    (default `false`, destructive) and guarded against empty imports.
  - Existing databases can be cleaned by the startup reconciliation on the next
    restart, or manually via `scripts/diagnose-duplicate-datapoints.sql` /
    `scripts/cleanup-duplicate-datapoints.sql` and the
    `scripts/check-ga-datapoints.sh` probe.


### Added
- **Import Warning for Multiply Mapped Group Addresses** — Surfaces ETS
  projection errors where one group address is mapped to more than one datapoint:

  **Why:** A group address is normally projected to a single datapoint. When two
  datapoints (e.g. from different functions) share the same GA, the API returns
  two resources for that GA, and the client/BFF must pick one — command and status
  paths can then diverge. The existing `detectDptConflicts()` only fires on
  *different* DPTs, so same-DPT duplicates (e.g., both `scaling`) went unnoticed.

  **What** (`src/semantic/semantic-mapper.js`): During the TTL import,
  `warnMultiplyMappedGAs()` groups the collected mappings by GA and logs a
  warning for every GA that resolves to more than one datapointId, e.g.:
  ```
  [Projection] ⚠️ GA 2/3/12 is mapped to 2 datapoints: GA-445 ("Treppe Position in %"), GA-531 ("Zimmer") — check ETS projection (a group address should map to a single datapoint)
  ```
  followed by a summary count. This is **logging only** — no hard failure and no
  `UNIQUE(ga)` constraint — so legitimate n:1 projections are not blocked while
  data-quality issues become visible in the startup log.

- **Automatic Fallback-State Reconciliation on Startup** — Self-healing of
  duplicate datapoints without manual SQL:

  **Why:** In practice the timing window cannot be avoided — new GAs are
  commissioned in ETS and start sending telegrams while the running gateway
  still has the old TTL, so synthetic `ga-<a>-<b>-<c>` states are persisted.
  After the TTL/project file is replaced and the container restarted, these
  become duplicates of the projected datapoint.

  **What:** During startup, **after** the TTL import and **before** connecting
  the KNX bus (new "Phase 3b" in `src/index.js`), the gateway now reconciles
  synthetic `current_state` rows onto their canonical `datapointId`
  (value-preserving; on conflict the newest value by `updated_at` wins). Only
  synthetic rows that have a matching mapping are touched — genuine unprojected
  datapoints are left intact.

  **Implementation** (`src/state/state-engine.js`):
  - `reconcileFallbackStates({ windowMinutes })` — finds synthetic-with-mapping
    rows via a targeted join and migrates them.
  - `migrateFallbackState(ga, canonicalId)` — value-preserving per-row migration
    (rename when no canonical row exists; copy the newest value and drop synthetic on
    conflict).

  **Configuration** (`env.example`):
  - `DATAPOINT_RECONCILE_ON_START` (default `true`) — enable/disable the startup
    reconciliation.
  - `DATAPOINT_RECONCILE_WINDOW_MINUTES` (default `60`) — only reconcile rows
    updated within the last N minutes; `0` = no limit (reconcile all).

  **Benefits:**
  - ✅ Duplicates are corrected automatically after a TTL replacement and restart.
  - ✅ Time-bounded by default (last 60 min) to target the latest commissioning.
  - ✅ Same value-preserving logic as the manual cleanup script; no bus impact
    (runs before Phase 4 connection).

2026-09-12
----------

### Changed
- **Dependency Update**: Replaced `adm-zip` with `fflate` for ZIP file handling
  - `fflate` provides better performance and a smaller bundle size
  - Fully compatible with existing ZIP import/export functionality

2026-08-31
----------

2026-07-29
----------

### Changed
- **Environment Variable Naming Convention Standardization (BREAKING CHANGE)** — Unified naming pattern for all boolean feature flags:
  
  **Renamed Variables:**
  - `KNX_SECURE` → `KNX_SECURE_ENABLED` (set to `true` to enable KNX IP Secure tunneling)
  - `KNX_READONLY` → `KNX_READONLY_ENABLED` (set to `true` to enable read-only mode)
  - `PRETTY_LOGS` → `PRETTY_LOGS_ENABLED` (set to `true` to enable pretty console logging)
  
  **Naming Convention Established:**
  - **Feature Flags**: `<MODULE>_<FEATURE>_ENABLED` — boolean variables that activate features when set to `true`
    - `KNX_SECURE_ENABLED`, `PRETTY_LOGS_ENABLED`, `KNX_READONLY_ENABLED`
  - **Disable Flags**: `<MODULE>_DISABLED` — boolean variables that deactivate subsystems when set to `true`
    - `KNX_DISABLED`, `OAUTH_DISABLED` (unchanged, already follow this pattern)
  
  **Migration Required:**
  Users must update their `.env` files and Docker configurations:
  ```bash
  # Before
  KNX_SECURE=false
  KNX_READONLY=false
  PRETTY_LOGS=true
  
  # After
  KNX_SECURE_ENABLED=false
  KNX_READONLY_ENABLED=false
  PRETTY_LOGS_ENABLED=true
  ```
  
  **Updated Documentation:**
  - `env.example` — All environment variable examples updated
  - All error messages and log output are updated to reference new variable names
  - Test suite fully migrated to the new naming convention
  
  **Files Modified:**
  - `env.example` — Configuration template
  - `src/knx/tunnel-options.js` — KNX Secure mode detection
  - `src/knx/tunnel-manager.js` — Read-only mode enforcement
  - `src/utils/logger.js` — Pretty logging configuration
  - `src/index.js` — Startup logging messages
  - `src/api/routes/datapoints.js` — Read-only error responses
  - `test/unit/test-tunnel-options.js` — All unit tests updated
  
  **Benefits:**
  - ✅ Consistent naming across all boolean configuration options
  - ✅ Clearer intent: `_ENABLED` for features, `_DISABLED` for protections
  - ✅ Easier maintenance and documentation
  - ✅ Reduced confusion between enable/disable semantics
  
  **Recommendation:**
  Target this change for the next **Major version release** to clearly signal the breaking change to users.

### Added

- **Bus Protection & Graceful Degradation** — Administrative control over KNX bus connectivity:
  
  **New Environment Variables:**
  - `KNX_DISABLED` (default: `false`) — Completely disable KNX tunnel connection without stopping API/DB/Semantic layers
    - Use case: maintenance windows, dry-run/testing environments, protecting the bus during diagnostics
    - All KNX write operations return HTTP 503 with error code `KNX_DISABLED`
    - Incoming telegrams are not processed; the system operates in pure database/API mode
  - `KNX_READONLY` (default: `false`) — Keep a tunnel connected but block outgoing writes (listen-only mode)
    - Use case: troubleshooting write issues, monitoring-only deployments, temporary read-only access
    - All KNX write operations return HTTP 403 with error code `KNX_READONLY`
    - Incoming telegrams are still processed and stored in the database
  
  **Implementation Details:**
  - `TunnelManager` checks both flags on startup and in `write()` method
  - Write errors throw custom exceptions with specific error codes (`KNX_DISABLED`, `KNX_READONLY`)
  - `DatapointsRouter` catches these errors and returns appropriate HTTP status codes and error payloads
  - Startup logging shows the current mode: 🚫 for disabled, 🔒 for read-only, or normal mode
  - Configuration documented in updated `env.example`
  
  **Benefits:**
  - ✅ Bus protection without full shutdown (API remains available for clients)
  - ✅ Zero-breaking-change feature (defaults to false, backward compatible)
  - ✅ Clear error messages and HTTP status codes for client applications
  - ✅ Useful for multi-tenant environments or controlled rollouts

- **Structured Logging Enhancement** — Improved observability and debugging:
  
  **Migration from Console Logging:**
  - Replaced ad-hoc `console.log()`, `console.error()`, `console.warn()` with structured logger calls
  - Affected modules: `src/api/routes/datapoints.js` (primary implementation)
  - Logger uses a consistent format: `{ msg: '...', key: value, error: err.message }`
  - Allows downstream log aggregation tools to parse and filter structured fields
  
  **New Log Points in DatapointsRouter:**
  - `getDatapointMappings()` — Query failures logged with context
  - `writeDatapointValue()` — Comprehensive instrumentation:
    - Info: datapoint not found (404 case)
    - Warn: datapoint not writable, missing metadata, unknown DPT, value decode failures
    - Warn: KNX write blocked due to `KNX_DISABLED` or `KNX_READONLY`
    - Error: tunnelManager unavailable, KNX write failed
    - Error: state update failure after successful KNX writing (non-fatal, logged but still returns success)
  
  **Emoji Prefixes for Visual Debugging:**
  - 🚫 — KNX bus disabled or write rejected
  - 🔒 — Read-only mode restrictions
  - ❌ — Fatal errors (KNX write failed)
  - Non-fatal warnings for client-side issues (bad input, missing metadata)
  
  **Benefits:**
  - ✅ Better root-cause diagnosis for API failures
  - ✅ Clearer distinction between recoverable and fatal errors
  - ✅ Structured fields enable downstream alerting and metrics extraction
  - ✅ Emoji prefixes make log scanning easier in high-volume environments

### Changed
- **CHANGELOG.md cleanup** — Removed redundant "2026-07-16" section (duplicate date marker)

2026-07-17
----------

### Added
- **KNX IP Secure Tunneling Integration** — Enterprise-grade encrypted KNX communication:
  
  **Architecture & Security:**
  - Full support for KNX IP Secure (encrypted, authenticated tunneling per spec KNX/IP 1.0a §3.9)
  - Delegation of all cryptographic work to KNXUltimate library (KNXClient handles a secure session establishment)
  - Environment variable-based mode selection: `KNX_SECURE=true/false` for zero-code switching
  
  **TunnelOptions Module** (`src/knx/tunnel-options.js`):
  - `createTunnelOptions(logger)` function evaluates `KNX_SECURE`, `KNX_HOST_PROTOCOL`, `KNX_KEYRING_FILE`, `KNX_KEYRING_PASSWORD`
  - **Classic Mode (default)**: No behavioral change, fully backward compatible
  - **Secure Mode**: Requires an ETS keyring file and password; forces TunnelTCP transport
  - Fail-fast validation: errors are thrown immediately if required env vars are missing /invalid (before a connection attempt)
  - Returns fully initialized KNXClient options object ready for a tunnel establishment
  
  **Integration with TunnelManager:**
  - `tunnel-manager.js` calls `createTunnelOptions()` in `connect()` method (line 61)
  - Automatic mode detection logged on connection: "Classic (TunnelUDP)" or "Secure (TunnelTCP)"
  - The success message differs for Secure: "✅ KNX connected — Secure session established" vs. "KNX connected"
  - All reconnection logic (health check, queue processing) works identically in both modes
  
  **Environment Variables:**
  - `KNX_SECURE`: Set to `true` to enable KNX IP Secure (default: `false`)
  - `KNX_HOST_PROTOCOL`: Transport protocol (`TunnelUDP` or `TunnelTCP`, default: `TunnelUDP`)
  - `KNX_KEYRING_FILE`: Path to ETS keyring file (`.knxkeys`) — required if `KNX_SECURE=true`
  - `KNX_KEYRING_PASSWORD`: Password protecting the keyring — required if `KNX_SECURE=true`
  - All documented in updated `env.example`
  
  **Documentation:**
  - Comprehensive integration specification in `docs/specifications/KNX_IP_Secure_Integration_Specification.md`
  - Architecture overview, spec references, implementation details, and security rationale
  - Configuration troubleshooting guide and operational runbook
  
  **Testing:**
  - Unit tests in `test/unit/test-tunnel-options.js` covering mode selection, validation, and error handling
  - Integration tests in `test/integration/knx-secure.test.sh` for end-to-end connectivity
  - Test utilities and scripts in `scripts/run-unit-tests.sh` and `scripts/test-knx-secure-integration.sh`
  
  **Benefits:**
  - ✅ Enterprise-ready security for sensitive KNX deployments
  - ✅ Zero-breaking-change adoption: existing classic deployments unaffected
  - ✅ Seamless mode switching via environment variables (no code changes)
  - ✅ Full reuse of reconnection resilience (auto-reconnect, queue, health check) in both modes
  - ✅ Fail-fast validation prevents runtime connection failures
  
- **TTL Loader Topology Enhancements** — Improved RDF parsing and device organization (since July 9):
  - **Enhanced Floor & Room Handling**: Automatic fallback for non-hierarchical structures (Building → Room without Floor)
  - **Device Collection Improvements**: More robust device URI extraction and context tracking
  - **Topology Logging**: Comprehensive logging for building, floor, room, and device counts for debugging
  - **Label Retrieval Refactoring**: Centralized private `#getLabel()` method using RDF namespaces (DC.title, RDFS.label, KNX.label)
  - **Address Normalization**: Enhanced `#normalizePhysAddress()` supporting hex, dot-notation, and invalid format handling
  - **Improved Debugging**: Debug-level logging for device mapping to rooms/floors/buildings
  
  **Files Modified:**
  - `src/semantic/ttl-loader.js` — Phase 1 (device collection), Phase 2 (topology building), private methods refactoring

- **Enhanced KNX IoT Test Suite** — Improved validation and error handling:
  - `scripts/test-knx-iot.sh` — Enhanced datapoint validation with comprehensive error handling
  - Better state change verification and messaging for test outcomes
  - Improved test result reporting for API integration testing

- **Database Statistics & Health Monitoring** — Encapsulated statistics operations:
  - **New `StatisticsStore` Class** (`src/storage/statistics-store.js`): Encapsulated database statistics operations
  - **Integration**: Integrated into `StatisticsLogger` for unified statistics handling
  - **Data Integrity Checks**: Null value handling, sanitization, and comprehensive validation
  - **Enhanced Database Summary**: Improved null handling in aggregation queries with default values
  - **Health Check Script Enhancements**:
    - Local mode support for direct database queries
    - API integration for health check verification
    - Better error handling and data validation
  - **Scripts Updated:**
    - `scripts/database-summary.sh` — Improved API URL handling, JSON validation
    - `scripts/db-health-check.sh` — Typo fixes, enhanced duplicate GA count retrieval
  
  **Benefits:**
  - ✅ More reliable database monitoring and statistics collection
  - ✅ Better error recovery and null value handling
  - ✅ Improved observability for database state and health

- **Advanced Data Quality Analytics – Phase 1** — Anomaly detection and NULL pattern analysis:
  
  **New StatisticsStore Methods:**
  - `getAnomalies(dpt, delta, since, limit)` — Detects temperature/value jumps using SQL `LAG()` window function
    - Calculates delta (absolute change) and delta_percent (percentage change)
    - Severity classification: `high` (> delta), `medium` (> delta/2), `low` (> delta/2)
    - Time gap analysis between consecutive measurements
    - Returns JSON:API response with `meta`, `data`, and `summary`
  
  - `getNullPatterns(dpts, since)` — Analyzes NULL value patterns temporally and spatially
    - **Temporal analysis**: NULL counts grouped by minute-of-hour (detects synchronized issues)
    - **Spatial analysis**: NULL counts grouped by group address (detects sensor communication errors)
    - Automatic diagnosis: likely causes and confidence scores
    - Actionable recommendations for remediation
  
  - `getDatapointSummary(datapointId, since)` — Comprehensive time-series statistics
    - 24-hour window: count, avg, min, max, stddev, median, quartiles (Q1, Q3)
    - 7-day window: measurements, values, anomaly count
    - Current state: latest value, age in seconds, status flag
    - Trend analysis: direction (rising/falling/stable), percentage change
  
  **REST API Endpoints:**
  - `GET /api/v2/stats/anomalies?dpt=9.001&delta=2.0&hours=24&limit=50` — Anomaly detection
    - Query parameters: `dpt` (sensor type), `delta` (threshold), `hours` (time window), `limit` (max results)
  
  - `GET /api/v2/stats/null-patterns?dpts=9.001,9.007&hours=24` — NULL pattern analysis
    - Query parameters: `dpts` (comma-separated DPT types), `hours` (time window)
  
  - `GET /api/v2/stats/datapoints/:id?hours=24` — Datapoint summary by ID or GA
    - Query parameters: `hours` (lookback period)
    - Path parameter: `:id` (datapoint ID or group address, e.g., '3/6/1')
  
  **Timestamp Conventions (Vendor Extensions):**
  - All responses follow a dual-timestamp format per `API_TIMESTAMP_CONVENTION.md`
  - UTC (ISO 8601): `timestamp` field for machine processing
  - Local time: `timestamp_local` field (Europe/Berlin) for developer readability
  - Example: `"timestamp": "2026-07-15T14:30:00Z", "timestamp_local": "15. Juli 2026 16:30:00"`
  
  **Benefits:**
  - ✅ Proactive detection of sensor malfunctions before critical failures
  - ✅ Root-cause diagnosis: distinguish network issues from sensor faults
  - ✅ Time-series analytics for trend monitoring and forecasting
  - ✅ Improved UX with dual timestamps (UTC for APIs, local for logs/debugging)
  - ✅ No performance impact: uses efficient SQL window functions and aggregations

- **Improved GitHub Workflows** — Enhanced CI/CD pipeline configuration:
  - **Dependency Audit Workflow**: Upgraded to latest action versions (checkout@v7, setup-node@v6), increased security level to `high`, and improved error handling
  - **Dependabot Configuration**: Enhanced with better labels, explicit commit message formatting, automatic rebase strategy, and staggered scheduling (npm on Monday, GitHub Actions on Tuesday)
  - **Create Release Workflow**: Updated to the latest action versions for consistency

- **Database Management API – Test Suite** — Comprehensive test coverage for database maintenance endpoints:
  - Automated test script in `scripts/test-database-management-api.sh`
  - Tests for all Phase 1 & 2 endpoints: health checks, database statistics, cleanup jobs, event purging, and optimization
  - Detailed documentation in `docs/DATABASE_MANAGEMENT_API_TESTS.md`
  - Includes operational impact assessment and performance considerations

- **KNX Connection Resilience & Automatic Reconnection** — Robust handling of network interruptions:

  **Automatic Reconnection Strategy:**
  - Phase 1: Exponential backoff for the first 10 attempts (2s, 4s, 6s, ..., 30s)
  - Phase 2: Persistent retry every 30 seconds indefinitely (never gives up)
  - **Never terminates**: System continues reconnecting forever until connection restored
  - Configuration via constants: `MAX_RECONNECT_ATTEMPTS`, `INITIAL_RECONNECT_DELAY_MS`, `MAX_RECONNECT_DELAY_MS`, `PERSISTENT_RECONNECT_INTERVAL_MS`

  **Outgoing Telegram Queue with FIFO Drop Policy:**
  - New `TelegramQueue` class (`src/knx/telegram-queue.js`) implements FIFO queue for outgoing writes
  - Max queue size: 100 (constant `MAX_QUEUE_SIZE`, configurable)
  - **FIFO Drop policy**: When the queue is full, the oldest telegram is dropped to make room for the newest
  - Write API requests return 200 OK even during disconnect (telegram queued for later delivery)
  - Queue automatically processes on reconnection (sends all queued telegrams in FIFO order)
  - Logging for queue status and dropped telegrams

  **Health Check:**
  - Periodic health check every 30 seconds (constant `HEALTH_CHECK_INTERVAL_MS`)
  - Detects silent connection losses (a connection object still exists but is no longer responsive)
  - Triggers automatic reconnection flow on detection

  **Event Emission:**
  - After 10 failed reconnection attempts, the system switches to persistent 30s retry mode
  - Event `knx:max-reconnect-attempts` emitted for admin alerting (email, SMS, dashboard notification)

  **Implementation Details:**
  - `TunnelManager.connect()` — Attempts connection with 10s timeout
  - `TunnelManager.scheduleReconnect()` — Manages exponential backoff + persistent retry
  - `TunnelManager.write()` — Queues telegrams if disconnected (never throws error)
  - `TunnelManager.processQueuedTelegrams()` — Sends all queued telegrams after reconnection
  - `TunnelManager.startHealthCheck()` / `stopHealthCheck()` — 30s health monitoring
  - All constants defined at top of `src/knx/tunnel-manager.js` for easy tuning

  **Documentation:**
  - Comprehensive guide in `docs/KNX_RECONNECT_RESILIENCE.md`
  - State transition diagram showing phases and flows
  - Usage examples for API requests during disconnect
  - Configuration and troubleshooting guide
  - `TelegramQueue` API reference with all methods

- **Duplicate Datapoints Prevention** — Filters orphaned states from API responses:
  - API no longer returns stale datapoints when switching KNX systems
  - Orphaned states (without corresponding datapoint_mappings) are automatically ignored
  - Affected endpoints: `GET /api/v2/datapoints`, `GET /api/v2/datapoints/:id`, `GET /api/v2/datapoints/:id/timeseries`
  - Documentation in `docs/DUPLICATE_DATAPOINTS_PREVENTION.md`

- **DPT History Database Views** — Performance optimization for DPT lookups:
  - New views: `v_dpt_current` (current DPT for each GA), `v_dpt_history` (complete change timeline)
  - `getDptAtTime()` now uses `v_dpt_history` view for efficient historical lookups
  - `getCurrentDptMap()` NEW method uses `v_dpt_current` for O(1) DPT lookups
  - `detectDptConflicts()` now O(n) instead of O(n²) using `getCurrentDptMap()`

- **TelegramQueue Class** — Separated queue logic from TunnelManager:
  - New file: `src/knx/telegram-queue.js`
  - FIFO queue with automatic drop policy
  - Methods: `push()`, `shift()`, `drain()`, `clear()`, `isEmpty()`, `isFull()`, `getStats()`, `getAll()`, `length`
  - Thread-safe for Node.js single-threaded environment
  - Testable in isolation, reusable in other contexts

- **Connection Constants** — Centralized configuration for KNX reconnection:
  - `HEALTH_CHECK_INTERVAL_MS = 30000` — Health check every 30 seconds
  - `INITIAL_RECONNECT_DELAY_MS = 2000` — Start with 2-second backoff
  - `MAX_RECONNECT_DELAY_MS = 30000` — Cap backoff at 30 seconds
  - `MAX_RECONNECT_ATTEMPTS = 10` — Switch to persistent mode after 10 attempts
  - `PERSISTENT_RECONNECT_INTERVAL_MS = 30000` — Persistent retry every 30 seconds
  - `MAX_QUEUE_SIZE = 100` — Maximum outgoing telegram queue size
  - All are configurable at top of `src/knx/tunnel-manager.js`
