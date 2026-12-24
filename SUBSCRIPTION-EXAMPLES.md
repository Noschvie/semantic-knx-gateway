# Subscription-Beispiele (aktueller Stand)

Dieses Dokument beschreibt den **aktuell implementierten** Stand in der Runtime.

## Szenario

Ein Dashboard moechte Updates erhalten, wenn sich Datapunkt-Werte aendern.

Aktuell gibt es in der Runtime:
- **HTTP Callback** (implementiert)
- **WebSocket Subscription** (implementiert)

---

## 1. Voraussetzungen

### 1.1 OAuth-Token mit Scope `manage`

Alle Endpunkte unter `/api/v2/subscriptions` sind mit Bearer-Auth geschuetzt und benoetigen den Scope `manage`. Fuer WebSocket genuegt zum Mitlesen `read`, siehe 4.2.

```bash
TOKEN=$(curl -s -X POST http://localhost:3000/oauth/access \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  -u 'knx-default-client:change-me-in-production' \
  -d 'grant_type=client_credentials&scope=manage' | jq -r '.access_token')
```

### 1.2 Header fuer Subscription-Requests

- `Authorization: Bearer <token>`
- `Accept: application/vnd.api+json`
- `Content-Type: application/vnd.api+json` (alternativ fuer POST/PATCH auch `application/json`)

---

## 2. HTTP Callback Subscription

### 2.1 Subscription anlegen

```bash
curl -X POST http://localhost:3000/api/v2/subscriptions \
  -H "Authorization: Bearer ${TOKEN}" \
  -H 'Accept: application/vnd.api+json' \
  -H 'Content-Type: application/vnd.api+json' \
  -d '{
    "data": {
      "type": "subscription",
      "attributes": {
        "subscriptionType": "callback",
        "url": "https://mein-dashboard.local/knx-callback",
        "secret": "mein-hmac-secret",
        "lifetime": 3600
      },
      "relationships": {
        "subscriptionDatapoints": {
          "data": [
            {
              "id": "123e4567-e89b-12d3-a456-426614174001",
              "type": "datapoint"
            },
            {
              "id": "123e4567-e89b-12d3-a456-426614174002",
              "type": "datapoint"
            }
          ]
        }
      }
    }
  }'
```

`lifetime` ist eine positive Zahl in Sekunden oder ein Objekt mit `hours`, `minutes` und/oder `seconds`, z. B. `{"hours": 1, "minutes": 30}`. Andere Werte, auch Strings wie `"3600"`, werden mit `422` abgelehnt. Ohne `lifetime` oder mit `null` laeuft die Subscription nicht ab. Das gilt auch fuer `PATCH`.

**Antwort (201):**

```json
{
  "data": {
    "id": "123e4567-e89b-12d3-a456-426614174000",
    "type": "subscription",
    "relationships": {
      "subscriptionDatapoints": {
        "links": {
          "related": "http://localhost:3000/api/v2/subscriptions/123e4567-e89b-12d3-a456-426614174000/datapoints"
        }
      }
    }
  }
}
```

---

### 2.2 Was wird an den Callback gesendet?

Bei Datapunkt-Aenderungen sendet der Dispatcher einen `POST` an die konfigurierte URL.

**Request-Header (Beispiel):**

```
POST /knx-callback HTTP/1.1
Host: mein-dashboard.local
Content-Type: application/vnd.api+json
Content-Length: 273
Date: Fri, 29 May 2026 10:00:00 GMT
User-Agent: KNX-IoT-Runtime/0.1.0
X-Callback-Signature: mN2A...base64...
```

Hinweise:
- `X-Callback-Signature` wird nur gesetzt, wenn bei der Subscription `secret` gesetzt ist.
- Die Signatur ist **base64-kodiert** (nicht `sha256=<hex>`).

**Request-Body (`UpdateEvent`):**

```json
{
  "data": [
    {
      "id": "123e4567-e89b-12d3-a456-426614174001",
      "type": "datapoint",
      "links": {
        "self": "/api/v2/datapoints/123e4567-e89b-12d3-a456-426614174001"
      },
      "attributes": {
        "value": "1",
        "timestamp": "2026-05-29T10:00:00.000Z"
      },
      "meta": {
        "datapointId": "GA-1",
        "ga": "1/1/1",
        "dpt": "1.001"
      }
    }
  ]
}
```

`id` ist die oeffentliche UUID des Datapunkts, wie bei `GET /api/v2/datapoints`. Die interne ID steht in `meta.datapointId`.

---

### 2.3 Signatur am Empfaenger pruefen

Die Runtime bildet die Signatur aus:
1. Request-Line inkl. CRLF (`POST /path HTTP/1.1\r\n`)
2. Host
3. Date
4. Content-Length
5. Raw-Body

```js
import { createHmac } from 'node:crypto';

function verifySignature({ callbackUrl, rawBody, date, contentLength, signatureHeader, secret }) {
  const parsed = new URL(callbackUrl);
  const requestLine = `POST ${parsed.pathname}${parsed.search} HTTP/1.1\r\n`;

  const signingString =
    requestLine +
    parsed.host +
    date +
    contentLength +
    rawBody;

  const expected = createHmac('sha256', secret)
    .update(signingString)
    .digest('base64');

  return signatureHeader === expected;
}
```

---

## 3. Weitere Subscription-Endpunkte

Alle Endpunkte benoetigen `Authorization: Bearer <token>` mit Scope `manage`.

- `GET /api/v2/subscriptions`
- `GET /api/v2/subscriptions/:id`
- `PATCH /api/v2/subscriptions/:id` (nur `url`, `secret`, `caCert`, `lifetime`)
- `DELETE /api/v2/subscriptions/:id`
- `GET /api/v2/subscriptions/:id/datapoints`
- `GET /api/v2/subscriptions/:id/installations`
- `GET /api/v2/subscriptions/:id/node`

Wichtig: Relationships koennen bei `PATCH` nicht geaendert werden.

---

## 4. WebSocket Subscription

Endpunkt: `ws://localhost:3000/messaging/ws` (hinter einem HTTPS-Proxy entsprechend `wss://`)

Der Pfad liegt **nicht** unter `/api/v2`. Andere Pfade werden beim Upgrade mit `404` abgewiesen.

### 4.1 Verbindung aufbauen

Voraussetzungen fuer den Upgrade-Request:
- `Authorization: Bearer <token>` mit mindestens einem der Scopes `read`, `write` oder `manage` (sonst `401` bzw. `403`)
- `Sec-WebSocket-Protocol: gw.knx.org` (sonst `400`)

Beispiel mit dem npm-Paket `ws` (Token wie in 1.1, aber mit `scope=read`, danach `export TOKEN`):

```js
import WebSocket from 'ws';

const ws = new WebSocket('ws://localhost:3000/messaging/ws', 'gw.knx.org', {
  headers: { Authorization: `Bearer ${process.env.TOKEN}` },
});

ws.on('open', () => {
  ws.send(JSON.stringify({
    action: 'subscribe',
    items: [{ id: '123e4567-e89b-12d3-a456-426614174001', type: 'datapoint' }],
  }));
});

ws.on('message', (raw) => console.log(JSON.parse(raw.toString())));
```

Hinweis: Die WebSocket-API im Browser kann keinen `Authorization`-Header setzen. Browser-Clients benoetigen daher ein Backend oder einen Proxy, der den Header ergaenzt.

### 4.2 Nachrichten vom Client

| `action` | Felder | Scope | Antwort (`type`) |
|----------|--------|-------|------------------|
| `subscribe` | `items[]` mit `id` und `type: "datapoint"` | `read` oder `manage` | `subscribed` |
| `read` | `id` | `read` oder `manage` | `readResult` |
| `write` | `id`, `value` | `write` | `writeResult` |

Kein Scope schliesst einen anderen ein. `manage` allein erlaubt daher kein `write`, wie bei `PUT /api/v2/datapoints/values`. Fehlt der Scope, folgt eine `error`-Nachricht mit Status `403`, die Verbindung bleibt offen.

Bei `subscribe` enthaelt `subscribed` nur die neu abonnierten Datapunkte. Unbekannte und bereits abonnierte IDs werden ohne Fehlermeldung uebersprungen.

### 4.3 Nachrichten vom Server

| `type` | Bedeutung |
|--------|-----------|
| `welcome` | Direkt nach dem Verbindungsaufbau |
| `subscribed`, `readResult`, `writeResult` | Antwort auf die jeweilige `action` |
| `update` | Neues Telegramm fuer einen abonnierten Datapunkt |
| `ping` | Heartbeat alle 30 Sekunden (JSON-Nachricht, keine Antwort erforderlich) |
| `error` | Fehler mit `errors[].status` und `errors[].detail` |

**Beispiel `update`:**

```json
{
  "type": "update",
  "data": [
    {
      "id": "123e4567-e89b-12d3-a456-426614174001",
      "type": "datapoint",
      "attributes": {
        "value": "true",
        "valueType": "string",
        "timestamp": "2026-05-29T10:00:00.000Z"
      },
      "meta": {
        "datapointId": "GA-1",
        "ga": "1/1/1",
        "dpt": "1.001"
      }
    }
  ]
}
```

### 4.4 Ablauf des Tokens

Laeuft das Access Token ab, schliesst der Server die Verbindung mit dem Close-Code `4401` (`Access token expired`). Der Client muss dann ein neues Token holen, sich neu verbinden und erneut `subscribe` senden. Werte, die sich dazwischen geaendert haben, liefert `read`.

Die Gueltigkeit steht in `expires_in` der Token-Antwort. Standard sind 24 Minuten, einstellbar ueber `OAUTH_ACCESS_TTL` (Sekunden).

### 4.5 Unterschiede zum HTTP Callback

- WebSocket-Subscriptions gelten nur fuer die Dauer der Verbindung. Nach einem Reconnect muss erneut `subscribe` gesendet werden.
- Sie werden nicht in der Datenbank gespeichert und erscheinen nicht unter `GET /api/v2/subscriptions`.
- `POST /api/v2/subscriptions` mit `subscriptionType: "websocket"` wird mit `422` abgelehnt. Bestehende Eintraege dieses Typs erhalten keine Updates und koennen mit `DELETE /api/v2/subscriptions/:id` entfernt werden.
- Eine Aktion `unsubscribe` gibt es nicht. Zum Abmelden die Verbindung schliessen.
- Es koennen nur Datapunkte abonniert werden, keine Installationen und kein Node.
- Der `CallbackDispatcher` bedient nur HTTP Callbacks. WebSocket-Updates versendet der `MessagingWebSocketServer`.
