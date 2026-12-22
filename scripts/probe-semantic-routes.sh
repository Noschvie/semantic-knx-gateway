#!/usr/bin/env bash

# probe-semantic-routes.sh
# Read-only probe of the devices, locations and functions routes of the
# KNX IoT 3rd Party API (only GET requests).
#
# chmod +x probe-semantic-routes.sh
# ./probe-semantic-routes.sh
#
# Optional: API_URL=https://gateway.example.com ./probe-semantic-routes.sh
#           OAUTH_CLIENT=... OAUTH_SECRET=... ./probe-semantic-routes.sh
#           OUT_DIR=./probe-out ./probe-semantic-routes.sh   (raw responses are saved there)
#           OAUTH_DISABLED=true ./probe-semantic-routes.sh   (local dev only, no token)
#
# Needs: curl, jq

API_URL="${API_URL:-http://localhost:3000}"
KNX_IOT="$API_URL/api/v2"
OAUTH_CLIENT="${OAUTH_CLIENT:-knx-default-client}"
OAUTH_SECRET="${OAUTH_SECRET:-change-me-in-production}"
OUT_DIR="${OUT_DIR:-./probe-out}"
SIZE="page%5Bsize%5D=1000"

mkdir -p "$OUT_DIR"

TOKEN=""
if [[ "${OAUTH_DISABLED:-false}" != "true" ]]; then
    TOKEN=$(curl -sf -X POST "$API_URL/oauth/access" \
        -H 'Content-Type: application/x-www-form-urlencoded' \
        -u "$OAUTH_CLIENT:$OAUTH_SECRET" \
        -d "grant_type=client_credentials&scope=read" | jq -r '.access_token') || {
        echo "❌ Could not get a token from $API_URL/oauth/access"
        exit 1
    }
    echo "✓ Got token: ${TOKEN:0:12}..."
fi

# get <name> <path>: saves the body to $OUT_DIR/<name>.json, prints the HTTP status
# and leaves the body in $BODY and the status in $CODE.
get() {
    local name="$1" path="$2" file="$OUT_DIR/$1.json"
    if [[ -n "$TOKEN" ]]; then
        CODE=$(curl -s -o "$file" -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$KNX_IOT$path")
    else
        CODE=$(curl -s -o "$file" -w '%{http_code}' "$KNX_IOT$path")
    fi
    BODY=$(cat "$file")
    printf '   %-4s GET %s\n' "$CODE" "$path"
}

section() { echo; echo "=== $1 ==="; }

declare -a SUMMARY
note() { SUMMARY+=("$1"); }

# ── Locations ────────────────────────────────────────────────────────────────
section "LOCATIONS"
get locations "/locations?$SIZE"
LOC_TOTAL=$(echo "$BODY" | jq -r '.meta.collection.total // "?"')
echo "   total: $LOC_TOTAL"
echo "$BODY" | jq -r '[.data[]? | .attributes.subtype // "n/a"] | group_by(.) | map("\(.[0]): \(length)") | join(", ")' | sed 's/^/   subtypes: /'
echo "   first location, keys:"
echo "$BODY" | jq -c '.data[0] // {} | {id, type, attributes, meta, relationships: (.relationships // {} | keys)}' | sed 's/^/   /'

ROOM_ID=$(echo "$BODY" | jq -r '[.data[]? | select(.attributes.subtype == "room")][0].id // empty')
ROOM_NAME=$(echo "$BODY" | jq -r '[.data[]? | select(.attributes.subtype == "room")][0].attributes.title // empty')
BUILDING_ID=$(echo "$BODY" | jq -r '[.data[]? | select(.attributes.subtype == "building")][0].id // empty')

if [[ -n "$BUILDING_ID" ]]; then
    echo
    echo "   building $BUILDING_ID:"
    get building_parent "/locations/$BUILDING_ID/parentlocation"
    get building_children "/locations/$BUILDING_ID/childlocations?$SIZE"
    echo "   children: $(echo "$BODY" | jq -r '.meta.collection.total // "?"')"
fi

if [[ -n "$ROOM_ID" ]]; then
    echo
    echo "   room \"$ROOM_NAME\" ($ROOM_ID):"
    get room_parent "/locations/$ROOM_ID/parentlocation"
    echo "   parent: $(echo "$BODY" | jq -r '.data.attributes.title // "null"')"
    get room_devices "/locations/$ROOM_ID/devices?$SIZE"
    ROOM_DEVICES=$(echo "$BODY" | jq -r '.meta.collection.total // "?"')
    echo "   devices in room: $ROOM_DEVICES"
    note "locations/{id}/devices for \"$ROOM_NAME\": HTTP $CODE, total $ROOM_DEVICES"
    get room_functions "/locations/$ROOM_ID/functions?$SIZE"
    note "locations/{id}/functions: HTTP $CODE"
else
    note "no room found in /locations"
fi

# How many rooms return devices at all? (checks the room name against slug id mismatch)
if [[ -n "$ROOM_ID" ]]; then
    echo
    echo "   devices per room (all rooms):"
    WITH=0
    ROOMS=0
    while IFS=$'\t' read -r rid rname; do
        [[ -z "$rid" ]] && continue
        ROOMS=$((ROOMS + 1))
        if [[ -n "$TOKEN" ]]; then
            cnt=$(curl -s -H "Authorization: Bearer $TOKEN" "$KNX_IOT/locations/$rid/devices?$SIZE" | jq -r '.meta.collection.total // 0')
        else
            cnt=$(curl -s "$KNX_IOT/locations/$rid/devices?$SIZE" | jq -r '.meta.collection.total // 0')
        fi
        [[ "$cnt" != "0" ]] && WITH=$((WITH + 1))
        printf '     %-40s %s\n' "$rname" "$cnt"
    done < <(jq -r '.data[]? | select(.attributes.subtype == "room") | [.id, .attributes.title] | @tsv' "$OUT_DIR/locations.json")
    note "rooms with at least one device via /locations/{id}/devices: $WITH of $ROOMS"
fi

# ── Devices ──────────────────────────────────────────────────────────────────
section "DEVICES"
get devices "/devices?$SIZE"
DEV_TOTAL=$(echo "$BODY" | jq -r '.meta.collection.total // "?"')
echo "   total: $DEV_TOTAL"
echo "   first device:"
echo "$BODY" | jq -c '.data[0] // {} | {id, type, attributes, meta, relationships}' | sed 's/^/   /'
echo "   attribute keys used by any device:"
echo "$BODY" | jq -r '[.data[]? | .attributes | keys[]] | unique | join(", ")' | sed 's/^/   /'
echo "   relationship keys used by any device:"
echo "$BODY" | jq -r '[.data[]? | (.relationships // {}) | keys[]] | unique | join(", ")' | sed 's/^/   /'
note "device attributes: $(echo "$BODY" | jq -r '[.data[]? | .attributes | keys[]] | unique | join(", ")')"
note "device relationships: $(echo "$BODY" | jq -r '[.data[]? | (.relationships // {}) | keys[]] | unique | join(", ")')"
echo "   devices with individualAddress: $(echo "$BODY" | jq '[.data[]? | select(.attributes.individualAddress != null)] | length')"
echo "   devices with physAddr:          $(echo "$BODY" | jq '[.data[]? | select(.attributes.physAddr != null)] | length')"

DEV_ID=$(echo "$BODY" | jq -r '.data[0].id // empty')
if [[ -n "$DEV_ID" ]]; then
    echo
    echo "   device $DEV_ID:"
    get device_one "/devices/$DEV_ID"
    get device_location "/devices/$DEV_ID/location"
    note "devices/{id}/location: HTTP $CODE"
    get device_datapoints "/devices/$DEV_ID/datapoints?$SIZE"
    note "devices/{id}/datapoints: HTTP $CODE"
fi

# ── Functions ────────────────────────────────────────────────────────────────
section "FUNCTIONS"
get functions "/functions?$SIZE"
FN_TOTAL=$(echo "$BODY" | jq -r '.meta.collection.total // "?"')
echo "   total: $FN_TOTAL"
echo "   first function:"
echo "$BODY" | jq -c '.data[0] // {} | {id, type, attributes, meta, relationships}' | sed 's/^/   /'
FN_ID=$(echo "$BODY" | jq -r '.data[0].id // empty')
if [[ -n "$FN_ID" ]]; then
    echo
    echo "   function $FN_ID:"
    get function_datapoints "/functions/$FN_ID/datapoints?$SIZE"
    echo "   datapoints: $(echo "$BODY" | jq -r '.meta.collection.total // "?"')"
    echo "   first datapoint: $(echo "$BODY" | jq -c '.data[0] // {} | {id, attributes: .attributes.title}')"
    FN_DP_ID=$(echo "$BODY" | jq -r '.data[0].id // empty')
    get function_location "/functions/$FN_ID/location"
    echo "   location: $(echo "$BODY" | jq -c '.data')"
    note "functions/{id}/location: HTTP $CODE, data = $(echo "$BODY" | jq -c '.data')"
    if [[ -n "$FN_DP_ID" ]]; then
        get function_dp_resolved "/datapoints/$FN_DP_ID"
        note "function datapoint id resolves in /datapoints/{id}: HTTP $CODE"
    fi
fi

# ── Datapoints ───────────────────────────────────────────────────────────────
section "DATAPOINTS"
get datapoints "/datapoints?page%5Bsize%5D=1"
DP_ID=$(echo "$BODY" | jq -r '.data[0].id // empty')
echo "   total: $(echo "$BODY" | jq -r '.meta.collection.total // "?"')"
echo "   datapoint relationship keys: $(echo "$BODY" | jq -r '[.data[]? | (.relationships // {}) | keys[]] | unique | join(", ")')"
if [[ -n "$DP_ID" ]]; then
    get datapoint_device "/datapoints/$DP_ID/device"
    note "datapoints/{id}/device: HTTP $CODE"
    get datapoint_functions "/datapoints/$DP_ID/functions?$SIZE"
    note "datapoints/{id}/functions: HTTP $CODE"
fi

# ── Summary ──────────────────────────────────────────────────────────────────
section "SUMMARY"
for line in "${SUMMARY[@]}"; do
    echo " - $line"
done
echo
echo "Raw responses are in $OUT_DIR"
