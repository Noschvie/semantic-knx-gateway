# Web-GUI-Spezifikation: Datenpunkte und Verlauf

**Status:** Entwurf zur fachlichen und technischen Prüfung  
**Version:** 0.1  
**Stand:** 2026-12-04  
**Geltungsbereich:** erste lesende Version der Web-GUI

> Dieser Entwurf enthält die aufgenommenen Rückmeldungen zu den Review-Punkten
> sowie weiterhin offene Vorschläge. Eine Gesamtfreigabe liegt noch nicht vor.
> Implementierung und Umsetzungsplanung erfolgen erst nach der Freigabe.
> Insbesondere ist die gewünschte vollständige Verlaufsansicht mit dem
> aktuellen Zeitreihen-Endpunkt noch nicht zuverlässig möglich (siehe A1).

**Sprache:** Die GUI ist englischsprachig. Dieses Spezifikationsdokument wird
auf Deutsch verfasst und anschließend automatisiert ins Englische übersetzt;
es gilt bis dahin als deutschsprachige Arbeitsgrundlage. Deutsche
Benutzertexte in diesem Dokument beschreiben deren Bedeutung und sind keine
verbindlichen GUI-Strings.

## 1. Ziel und Kontext

Das bestehende Semantic KNX Gateway stellt sein semantisches Anlagenmodell,
aktuelle Datenpunktwerte und historische Telegramme über eine REST-API bereit.
Eine eigenständige, in Go implementierte Web-Anwendung soll diese Informationen
für Betreiber und technisch interessierte Anwender verständlich visualisieren.
Die Anwendung greift ausschließlich über die API auf das Gateway zu, nicht
direkt auf Datenbank, KNX-Bus oder interne JavaScript-Komponenten.

Der primäre Arbeitsablauf lautet: **Datenpunkt finden → aktuellen Zustand und
Eigenschaften prüfen → Verlauf für einen Zeitraum untersuchen**. Die
semantische Identität des Datenpunkts steht im Vordergrund; die KNX-Gruppenadresse
ist eine ergänzende technische Eigenschaft, kein eindeutiger GUI-Schlüssel.

### 1.1 Ziele der ersten Version

- Datenpunkte mit bekannten und noch nicht vorhandenen aktuellen Zuständen
  auffinden und unterscheiden.
- Wert, Zeitstempel, Typ und verfügbare technische und semantische Eigenschaften
  eines Datenpunkts nachvollziehbar darstellen.
- Historische Werte für einen wählbaren Zeitraum als geeignete Visualisierung
  und zugängliche Tabelle anzeigen, einschließlich erkennbarer Einschränkungen.
- Auf Desktop, Tablet und Smartphone benutzbar sein.
- Backend-Fehler, fehlende Daten und unvollständige Ergebnisse klar darstellen.

### 1.2 Nicht Bestandteil

KNX-Werte schreiben oder Geräte steuern, Benutzerverwaltung im Gateway,
Alarmierung, Dashboards mit frei konfigurierbaren Widgets, Exporte, Importe,
Datenbankverwaltung, Mehranlagenbetrieb und externe Integrationen sind nicht
Teil dieser Version. Die API besitzt teilweise entsprechende Funktionen;
deren Vorhandensein begründet keinen GUI-Umfang. Eine Echtzeitgarantie oder
WebSocket-Integration ist ebenfalls nicht vorgesehen.

## 2. Designentscheidungen für das Review

| ID | Vorschlag | Begründung und Konsequenz |
|---|---|---|
| D1 | Eigenständiger Go-Webserver als Backend for Frontend (BFF); HTML serverseitig erzeugen, gezieltes Browser-JavaScript für Interaktion und Diagramme. | Go implementiert Anwendung und API-Client; der Browser benötigt weiterhin HTML/CSS und gegebenenfalls JavaScript. Kein Go/WASM und kein eigenständiges SPA-Framework als Voraussetzung. Konkrete Bibliotheken bleiben offen. |
| D2 | Eine konfigurierte Gateway-Instanz pro GUI-Installation; die GUI verwendet REST und einen dedizierten Gateway-OAuth-Client mit ausschließlich `read`-Scope. | Das Gateway-Token wird unabhängig vom Benutzer-Login per `client_credentials` angefordert; es ist kein aus dem Keycloak-Token abgeleitetes Benutzer-Token. Kein Browserzugriff auf Gateway-Credentials, keine schreibenden KNX-Aktionen. |
| D3 | Benutzer-Login mit Keycloak über OIDC Authorization Code + PKCE; der Go-Dienst verwaltet die Sitzung und prüft die GUI-Zugriffsberechtigung. TLS für Browser, Keycloak und Gateway. | Das Gateway sieht ausschließlich den technischen Client. Eine benutzerbezogene Autorisierung im Gateway oder ein Token-Exchange ist für die erste Version nicht vorgesehen. |
| D4 | Datenpunktliste als Einstieg, Detailansicht mit Eigenschaften und Verlauf; semantische Beziehungen nur anzeigen, wenn zuverlässig verfügbar. | Der Hauptablauf benötigt keine separate Navigationshierarchie oder Annahmen über vollständige ETS-Zuordnungen. |
| D5 | Standardaktualisierung durch REST-Polling alle 30 Sekunden, nur bei sichtbarer Seite; manuelle Aktualisierung jederzeit. | Einfaches Modell ohne WebSocket-Abhängigkeit; Werte sind Momentaufnahmen, keine Echtzeitgarantie. Polling-Intervall ist betrieblich konfigurierbar. |
| D6 | Englisch als GUI-Sprache; Zeitzone und Datums-/Zahlenformat entsprechend den Browser-Einstellungen, bei nicht bestimmbarer Zeitzone UTC. | Zeitangaben immer mit Zeitzonenkennung bzw. UTC-Offset ausweisen; ein separater Sprach- oder Zeitzonenwechsel in der GUI ist nicht Teil der ersten Version. Die Spezifikation bleibt zunächst deutsch und wird automatisiert übersetzt. |
| D7 | Die GUI richtet sich nach den GUI-Richtlinien und etablierten Gestaltungsmustern von `phylax-syslog-viewer`, statt ein eigenes Designsystem zu erfinden. | Gestaltung, Komponenten und Interaktionsmuster werden nach Prüfung der Vorlage übernommen, soweit sie zum Funktionsumfang passen; Abweichungen sind zu begründen. Barrierefreiheit bleibt eine Anforderung. |
| D8 | Verlauf standardmäßig letzte 24 Stunden; Zeiträume bis zu einem Kalendermonat, weitere Zeiträume und freier Zeitraum erst mit verlässlichem API-Vertrag gemäß A1. | Verhindert, dass eine leere oder abgeschnittene Antwort als vollständige Historie präsentiert wird. A1 ist auch für die korrekte Darstellung der 24 Stunden relevant. |
| D9 | Docker-Container; Images für `linux/amd64` und `linux/arm64` über GitHub Actions. | Das Betriebs- und Veröffentlichungsmodell ist festgelegt; konkrete Workflow-Ausgestaltung und Image-Registry bleiben offen. |

## 3. Informationsarchitektur und Interaktion

### 3.1 Datenpunktübersicht

Die Startseite enthält einen Seitentitel, einen sichtbaren Status der letzten
erfolgreichen Aktualisierung, eine Suche, eine manuelle Aktualisierung und eine
Liste bzw. Tabelle der Datenpunkte. Jede Zeile enthält, soweit vorhanden:

| Element | Anzeige |
|---|---|
| Name | `attributes.title`; sonst technische ID als Fallback |
| Aktueller Wert | sicher formatierter Wert einschließlich Einheit nur bei verlässlich bekannter Einheit |
| Letzte Wertaktualisierung | `attributes.timestamp` mit Zeitzonenangabe; sonst „Kein aktueller Wert“ |
| Typ | DPT aus `meta.dpt`, falls vorhanden |
| Gruppenadresse | lesbare Adresse aus `meta.ga`, falls vorhanden |

Ein Klick bzw. Tastaturaktivierung öffnet die Detailansicht über die
API-Ressourcen-ID. Der Browser-Zurück-Button stellt die vorherigen Such- und
Seitenparameter wieder her. Auf kleinen Bildschirmen wird die Tabelle ohne
Informationsverlust als Kartenliste oder horizontal scrollbar dargestellt.

**Suche:** Teilzeichenkette, ohne Unterscheidung der Groß-/Kleinschreibung,
über Name, `meta.ga`, DPT und Ressourcen-ID. Sie gilt für die gesamte
Datenpunktmenge, nicht nur für die sichtbare Seite. Da der aktuelle API-Filter
keine allgemeine Teilzeichenkettensuche anbietet, lädt der Go-Dienst für diesen
Vorschlag sämtliche API-Seiten und filtert danach; er signalisiert Ladefortschritt
und zeigt bei fehlgeschlagener oder begrenzter Erfassung ausdrücklich
„Suchergebnisse möglicherweise unvollständig“ statt „keine Treffer“.
Seitengröße in der GUI: standardmäßig 50, mit Vor-/Zurück-Navigation und
Trefferzahl, sofern vollständig ermittelbar. Die GUI-Paginierung erfolgt nach
der Suche. Bei gleichzeitig veränderlicher Datenbasis ist ein konsistenter
Snapshot durch die API nicht garantiert; Aktualisierung und mögliche
Unvollständigkeit sind sichtbar zu machen.

### 3.2 Datenpunktdetail

Ein Breadcrumb führt zurück zur Übersicht. Der Seitenkopf zeigt Name, aktuellen
Wert und Zeitstempel sowie den Aktualisierungsstatus. Darunter:

1. **Eigenschaften:** Ressourcen-ID, interne Datenpunkt-ID, Gruppenadresse,
   DPT, `datapointType`, `valueType`, `readable` und `writable`, soweit von
   der API geliefert. Fehlendes wird als „Nicht verfügbar“ gekennzeichnet.
   `writable` ist eine API-Eigenschaft, kein Schalter und keine Zusicherung,
   dass ein physischer Schreibvorgang möglich ist.
2. **Semantischer Kontext:** vorhandene und zuverlässig auflösbare Geräte-,
   Funktions- und Standortzuordnungen. Bei fehlender oder nicht auflösbarer
   Beziehung „Zuordnung nicht verfügbar“ anzeigen; keine Zuordnung aus
   Gruppenadressen oder Namen erfinden.
3. **Verlauf:** Zeitraumsteuerung, Diagramm bzw. typgerechter Ersatz und
   Ereignistabelle gemäß Abschnitt 3.3.

Die Detailansicht ist per URL mit Ressourcen-ID direkt aufrufbar. Ein nicht
existierender Datenpunkt wird als solcher angezeigt und bietet einen Rückweg
zur Übersicht.

### 3.3 Verlauf

Für den freizugebenden Zielzustand bietet die Ansicht „24 Stunden“, „7 Tage“,
„1 Monat“ und einen frei wählbaren Start-/Endzeitpunkt bis maximal einem
Kalendermonat. Längere Bereiche werden mit einer verständlichen
Validierungsmeldung abgelehnt, nicht still gekürzt. Start und Ende sind
in der angezeigten Zeitzone einzugeben und für die API als eindeutige
RFC-3339-Zeitpunkte mit Offset bzw. UTC zu übertragen. Das Intervall ist
`[Start, Ende)`; Start muss vor Ende liegen. Die umgerechneten absoluten
Zeitpunkte sind bei der Anzeige nachvollziehbar; mehrdeutige oder nicht
existierende lokale Zeiten beim Sommerzeitwechsel dürfen nicht stillschweigend
interpretiert werden.

Die Zeitspanne begrenzt die Ereignismenge nicht allein: Sie hängt von der
Telegrammrate, rückwirkenden Importen und der Speicherung ab. Beispiel: Ein
Ereignis pro Minute ergibt in 30 Tagen etwa 43.200 Ereignisse pro Datenpunkt,
ein Ereignis pro Sekunde etwa 2.592.000. Eine belastbare Obergrenze oder
Performance-Zusage lässt sich ohne Angaben zur Ereignisrate nicht ableiten.
Auch für einen Monat sind daher vollständige, begrenzte Seiten und ein
sichtbarer Hinweis auf partielle Ergebnisse erforderlich; die Gesamtmenge
darf nicht still abgeschnitten werden.

- **Numerische DPTs:** Zeitachse mit Werten, Punkten und verbindender
  Treppendarstellung; keine interpolierten Messwerte als Beobachtungen
  ausgeben. Achse und Tooltip enthalten die Einheit nur, wenn diese zuverlässig
  bekannt ist. Numerische Konvertierung nur bei bekannt numerischem DPT und
  vollständig gültigem, endlichem Wert; keine Umdeutung beliebiger Strings.
- **Binäre DPTs:** zeitliche Zustandsdarstellung bzw. Treppendiagramm;
  Beschriftung nur bei gesicherter Bedeutung, sonst Originalwert.
- **Text, Objekte, unbekannte oder gemischte Typen:** Tabelle statt eines
  irreführenden numerischen Diagramms. `valueType: object` kann ein Array
  oder ein JSON-kodierter String sein; unparsebare Werte bleiben als
  Originaltext sichtbar. Null ist kein Nullwert und keine „0“.
- Tabelle: Zeitstempel und Originalwert, optional historische DPT-Information,
  falls von der API geliefert. Alle Werte bleiben auch ohne Maus und ohne
  Diagramm nutzbar. DPT-Wechsel dürfen nicht still mit dem aktuellen DPT
  interpretiert werden; bei fehlender historischer Typinformation ist die
  Interpretation als unsicher zu kennzeichnen.
- Leerer Zeitraum bedeutet nur „Keine Ereignisse für diesen Zeitraum“, wenn
  die Abfrage vollständig und erfolgreich war. Bei nicht nachgewiesener
  Vollständigkeit bzw. begrenzter Erfassung stattdessen einen deutlichen
  Hinweis anzeigen. Keine erfundenen Daten, keine implizite Aggregation.

Die GUI darf Werte für ein Diagramm nur dann reduzieren oder aggregieren, wenn
Verfahren und Umfang sichtbar sind und die vollständige Tabelle weiterhin
erreichbar ist. Für diese Version ist keine serverseitige Aggregation
vorausgesetzt. A1 definiert die Voraussetzung für vollständig navigierbare
Historien auch bei vielen Ereignissen.

**Übliche DPTs und Einheiten:** Die erste Version soll häufig verwendete
Typen und ihre Einheiten lesbar darstellen, soweit das Backend Wert und DPT
verlässlich liefert. Als Ausgangspunkt für die noch zu bestätigende
Unterstützungsmatrix dienen Schalten/Zustand (`1.x`), Skalierung (`5.001`,
Prozent), Temperatur (`9.001`, °C), Beleuchtungsstärke (`9.004`, lx) und
relative Luftfeuchte (`9.007`, %). Die Liste ist ein Vorschlag, keine
vollständige Zusicherung für alle Untertypen oder Backend-Decoder. Für
unbekannte oder nicht eindeutig zuordenbare DPTs/Einheiten gilt die
Originalwert-Darstellung ohne erfundene Einheit; verbindliche Auswahl und
Behandlung historischer DPT-Wechsel sind noch festzulegen.

### 3.4 Zustände und Fehlermeldungen

| Situation | Verhalten |
|---|---|
| Initiales Laden / Aktualisierung | Ladezustand bzw. Aktualisierungsanzeige; vorhandene Daten bleiben sichtbar, wenn eindeutig als älter gekennzeichnet. |
| Keine Datenpunkte / keine Suchtreffer | Unterschiedliche, verständliche Leerzustände; keine Treffer nur nach vollständiger Suche. |
| Kein aktueller Zustand | Wert und Zeit als nicht vorhanden markieren; nicht als offline oder defekt interpretieren. |
| Historie unvollständig oder nicht verfügbar | Betroffenen Zeitraum und Einschränkung nennen; keine Vollständigkeit behaupten. |
| Keine GUI-Sitzung / Sitzung abgelaufen | Anmeldung über Keycloak anbieten bzw. erneut starten; geschützte Inhalte bleiben unzugänglich. |
| GUI-Berechtigung fehlt / Keycloak nicht verfügbar | Zugriff verweigern bzw. verständlichen Anmeldefehler anzeigen; kein Rückfall auf anonymen Zugriff. |
| 401 / 403 vom Gateway | Server erneuert bei 401 einmalig das Token und wiederholt sichere Leseanfragen; bei erneutem Fehler bzw. 403 verständlicher Berechtigungsfehler. Keine Secrets ausgeben. |
| 404 | Datenpunkt nicht gefunden; Rückweg zur Übersicht. |
| 429 / 5xx / Netzwerkfehler | Verständlicher Fehler mit manueller Wiederholung; letztes erfolgreiches Laden als Zeitpunkt anzeigen, keine endlose schnelle Wiederholung. |
| Teile der Detailansicht nicht verfügbar | Fehler auf betroffenen Bereich beschränken; andere verlässliche Informationen erhalten. |

Bei erneuter Sichtbarkeit des Browser-Tabs wird aktualisiert. Eine ausbleibende
Aktualisierung wird anhand des letzten erfolgreichen Abrufs angezeigt; das
Alter des Datenpunktwerts selbst ist davon getrennt. Weder ein alter
Zeitstempel noch eine erfolgreiche API-Antwort beweist die KNX-Verbindung.

## 4. API-Vertrag und Projektbefund

### 4.1 Bestehende Schnittstellen

Die implementierten Routen unter `src/api` sind maßgeblich für den Ist-Befund;
die [beigefügte KNX-OpenAPI-Datei](../../knxiot_api_openapi.yaml) beschreibt
den Standard und nicht alle projektspezifischen Erweiterungen. Insbesondere
nennt sie als Standard-Basispfad `api/v1`, während das Gateway derzeit
`/api/v2` verwendet. API-Basis und OAuth-Ursprung sind konfigurierbar;
derzeit ist der Token-Endpunkt `/oauth/access`.

| GUI-Bedarf | Aktueller Endpunkt | Befund |
|---|---|---|
| Liste und aktueller Zustand | `GET /api/v2/datapoints` | JSON:API `data` und `meta.collection`; `page[number]` nullbasiert, `page[size]` max. 1000. Umfasst Mappings ohne aktuellen Zustand. Exakte Filter u. a. für GA, Standort und Gerät; keine allgemeine Teiltextsuche. |
| Detail | `GET /api/v2/datapoints/{id}` | `id` aus der Liste verwenden. Wert und Metadaten unter `attributes` bzw. `meta`; `meta.hasCurrentState` unterscheidet fehlenden Zustand. |
| Verlauf | `GET /api/v2/datapoints/{id}/timeseries` | JSON:API; implementiert `filter[timestamp][ge/le/gt/lt]` und Paginierung. Die tatsächliche Datenauswahl ist jedoch durch A1 eingeschränkt. |
| Alternativer Verlauf | `GET /api/v2/datapoints/{id}/history` | Vendor-Erweiterung mit `startTime`, `endTime`, `limit`; ruft die Daten direkt mit der übergebenen internen Datenpunkt-ID ab und löst die Ressourcen-UUID nicht wie `timeseries` auf. Kein Ersatz ohne geprüften Vertrag zu Identität und Vollständigkeit. |
| Beziehungen | `GET /api/v2/locations`, `/devices`, `/functions` sowie implementierte Unterrouten | Semantische Beziehungen sind nicht vollständig aufgelöst. Die Implementierung liefert zum Teil Links mit `/api/v1`; nicht blind als verlässliche `/api/v2`-URLs übernehmen. |
| Token | `POST /oauth/access` | `client_credentials`; Token und Secret bleiben ausschließlich im Go-Dienst. |

Bei normalen API-Aufrufen `Accept: application/vnd.api+json` verwenden.
Vendor-Erweiterungen können andere Antwortstrukturen haben; nicht alle
Antworten sind trotz Content-Type JSON:API-Objekte. Fehler können als
`errors[]` oder bei Erweiterungen anders strukturiert sein. ISO-Zeitstempel
für Verarbeitung bevorzugen; lokale Anzeige unabhängig vom vom Backend ggf.
mitgelieferten formatierten Zeittext erzeugen.

**Wertmodell:** Auch numerische und boolesche Werte werden vom Gateway häufig
als Strings mit `valueType: string` ausgegeben. Einheiten sind im
Datenpunkt-Response nicht generell als Feld zugesichert. `readable` und
`writable` können im Transformationscode Standardwerte sein. Ein
`knx:dptAtCapture` wird nur optional geliefert; sein Fehlen belegt nicht,
dass sich der DPT nie geändert hat.

### 4.2 A1: Historie und Vollständigkeit — Freigabeblocker

Der zugehörige Backend-Change-Request wird in
[#83](https://github.com/Noschvie/semantic-knx-gateway/issues/83) verfolgt.

Die aktuelle Implementierung von `timeseries` ruft
`getHistory(..., { limit: 100_000 })` ohne Zeitgrenzen auf. Der Event-Store
verwendet dann standardmäßig **die letzten 24 Stunden bis zum Abrufzeitpunkt**,
sortiert absteigend und begrenzt auf 100.000 Ereignisse. Erst danach filtert
und paginiert der Router. Somit sind ältere Zeiträume nicht abrufbar, und auch
innerhalb von 24 Stunden kann die Antwort vor der Filterung abgeschnitten sein.
`meta.collection.total` beschreibt nur diese vorbegrenzte Menge und beweist
keine Vollständigkeit. Zusätzlich wird bei fehlendem aktuellem Zustand keine
Historie geladen. Die beigefügte OpenAPI-Beschreibung fordert für diesen
Endpunkt, Paginierungsparameter zu ignorieren; der aktuelle Router paginiert
dagegen tatsächlich.

**Für die Freigabe des Verlaufs-Zielzustands benötigter Vertrag:**

- Abfrage nach der **öffentlichen Datenpunkt-ID**, echte Filterung im
  angefragten Zeitraum vor jeder Begrenzung, eindeutige Intervallgrenzen und
  definierte Reihenfolge; Historie darf nicht vom aktuellen Zustand abhängen.
- Vollständiges, stabiles Durchblättern auch bei mehr als 100.000 Ereignissen
  und gleichzeitigen neuen Telegrammen; deterministische Fortsetzung auch bei
  gleichen Zeitstempeln. Falls eine Grenze besteht, muss sie ausdrücklich
  maschinenlesbar und in der GUI sichtbar sein.
- Klare Semantik für leere Ergebnisse, Fehler und historische DPT-Information;
  gegebenenfalls aggregierte Daten explizit als solche kennzeichnen.
- Entscheidung im Review, ob der bestehende Endpunkt standardkonform angepasst
  oder eine dokumentierte Vendor-Erweiterung für diesen Vertrag geschaffen
  wird. Keine Backend-Änderung ist durch diesen Entwurf bereits freigegeben.

#### Vorschlag A1.1: Kleiner API-Vertrag für die erste Version

**Status: Vorschlag, weder implementiert noch freigegeben.** Ein neuer
Vendor-Endpunkt liefert unveränderte Ereignisse für einen Datenpunkt. Er lässt
die bestehende `timeseries`-Route und deren Kompatibilität zunächst unangetastet
und vermeidet es, der KNX-Standardroute ein anderes Paginierungsverhalten
zuzuschreiben. Die Wahl der Route und der Abfragestrategie ist im Review
freizugeben.

```http
GET /api/v2/datapoints/{id}/history-events?start=2026-12-01T00%3A00%3A00Z&end=2026-12-02T00%3A00%3A00Z&limit=2
Accept: application/vnd.api+json
Authorization: Bearer <read-token>
```

| Parameter | Vorschlag |
|---|---|
| `{id}` | Öffentliche Datenpunkt-Ressourcen-ID aus `GET /datapoints`; der Server löst sie selbst in die interne ID auf. |
| `start`, `end` | Beide erforderlich, RFC 3339 mit Zeitzonenoffset; `start < end`. Halb offenes Intervall `[start, end)`. Der Server filtert vor Paginierung und Limit. |
| `limit` | Optionale Anzahl pro Seite, Standard 500, zulässig 1–1000; außerhalb des Bereichs Fehler statt stiller Korrektur. Keine Begrenzung der Gesamtzahl der Ergebnisse. |
| `cursor` | Undurchsichtiger Fortsetzungswert aus der vorherigen Antwort. Auf Folgeseiten müssen ID, Zeitbereich und Limit unverändert bleiben; manipulierte, ungültige oder nicht passende Cursor ergeben einen Fehler. |

Die Antwort ist ein JSON:API-orientiertes Dokument. Beispiel für die erste
Seite; `nextCursor` ist ein Platzhalter, kein vom Client zu interpretierendes
Format:

```json
{
  "meta": {
    "query": {
      "datapointId": "550e8400-e29b-4abc-a123-123456789abc",
      "start": "2026-12-01T00:00:00Z",
      "end": "2026-12-02T00:00:00Z"
    },
    "page": {
      "limit": 2,
      "returned": 2,
      "nextCursor": "<opaque-cursor>"
    }
  },
  "data": [
    {
      "id": "<opaque-event-id-1>",
      "type": "history-event",
      "attributes": {
        "timestamp": "2026-12-01T00:15:00Z",
        "value": "21.4",
        "valueType": "string",
        "dptAtCapture": "9.001"
      }
    },
    {
      "id": "<opaque-event-id-2>",
      "type": "history-event",
      "attributes": {
        "timestamp": "2026-12-01T00:30:00Z",
        "value": null,
        "valueType": "string",
        "dptAtCapture": null
      }
    }
  ]
}
```

**Verbindliche Semantik des Vorschlags:**

- `data` enthält ausschließlich gespeicherte Ereignisse im angefragten
  Zeitraum, keine Interpolation, Aggregation oder Umdeutung in den aktuellen
  DPT. `value` und `valueType` folgen dem bestehenden API-Wertmodell;
  `dptAtCapture` ist nur bei verlässlicher Information gesetzt, sonst `null`.
  Eine Einheit wird nicht erfunden. Eine Ereignis-ID ist innerhalb der
  Ergebnismenge stabil und eindeutig.
- Reihenfolge: Zeitstempel aufsteigend, bei gleichen Zeitstempeln durch einen
  stabilen eindeutigen Ereignisschlüssel aufgelöst. Die Speicherung verwendet
  derzeit `(ts, ga)` als Primärschlüssel; ob dieser Schlüssel inklusive voller
  Zeitpräzision für den Vertrag genügt, ist bei der Umsetzung zu überprüfen.
- Die erste Anfrage definiert einen **konsistenten Snapshot** der erfassten
  Ereignisse; alle Folgeseiten beziehen sich auf genau diesen Snapshot.
  Neue oder nachträglich importierte Ereignisse sowie Löschungen dürfen die
  laufende Seitennavigation nicht unbemerkt verändern. Wie dieser Snapshot
  effizient bereitgestellt wird, ist bewusst nicht vorgegeben. Ist seine
  Konsistenz nicht mehr gewährleistet, muss der Server einen Fehler melden;
  er darf keine scheinbar vollständige Antwort liefern.
- `nextCursor` ist `null`, wenn der Snapshot vollständig gelesen wurde; es
  gibt keine versteckte Gesamtobergrenze. Ein vollständig leerer Zeitraum
  ergibt `data: []`, `returned: 0`, `nextCursor: null`. Es wird keine
  Gesamtzahl versprochen. Die GUI darf ein Gesamtergebnis erst nach Lesen
  aller Seiten bzw. als ausdrücklich partiell bezeichnen.
- Ein Cursor gilt vorgeschlagen **10 Minuten** nach Erstellung des Snapshots.
  Nach Ablauf oder Verlust des Snapshots antwortet der Server mit `410 Gone`;
  die GUI verwirft den unvollständigen Durchlauf bzw. markiert ihn und bietet
  einen Neustart an. Kein stiller Wechsel auf einen neuen Snapshot.
- `400 Bad Request` für ungültige Parameter oder nicht passenden Cursor,
  `401`/`403` für Authentifizierung/Berechtigung, `404` für unbekannte
  Datenpunkt-ID, `410` für abgelaufenen oder verlorenen Snapshot;
  Ressourcen-/Backendfehler sind als Fehler auszuweisen. Fehlerantworten
  verwenden `errors[]` mit `status`, `title` und `detail`, ohne Geheimnisse.
  Ein fehlender aktueller Zustand allein ergibt keinen Fehler und schließt
  historische Ereignisse nicht aus.

**Gezielte Vertragsprüfung:** Grenzen `[start, end)`, Zeitstempel mit Offset,
zwei Ereignisse mit gleichem Zeitstempel, mehr als 100.000 Ereignisse,
Seitenübergänge und leeres Ergebnis prüfen. Während des Blätterns müssen auch
neue Ereignisse, rückdatierte Importe und Löschungen sowie Cursorablauf
getestet werden. Historische Typinformation, Nullwerte und fehlender
aktueller Zustand sind gesonderte Fälle. Ressourcenaufwand und Snapshot-Strategie
sind vor Freigabe mit den erwarteten Anlagengrößen abzuwägen.

Solange A1 nicht erfüllt ist, darf eine Vorabansicht die aktuelle API nur mit
einem gut sichtbaren Hinweis „Verlauf möglicherweise unvollständig; aktuell nur
letzte 24 Stunden“ verwenden. Zeiträume außerhalb des verfügbaren Fensters
werden nicht angeboten; selbst innerhalb dieses Fensters wird Vollständigkeit
nicht behauptet. A1 blockiert die Abnahme des vollständigen Verlaufs.

### 4.3 Weitere Integrationsrisiken

- **A2 — Beziehungen:** Die transformierten Datenpunkt-Links und Teile der
  Funktions-/Gerätelinks weichen vom tatsächlichen Mount-Pfad ab; einige in
  der OpenAPI beschriebene Beziehungen sind nicht als entsprechende Routen
  implementiert. Die GUI beschränkt sich in dieser Version auf nachweislich
  durch das Backend auflösbare Zuordnungen; eine Backend-Erweiterung für
  semantische Beziehungen ist nicht Voraussetzung.
- **A3 — Suche und Last:** Das Backend baut die Datenpunktmenge bereits vor
  seiner Paginierung auf. Alle Seiten für eine vollständige Teiltextsuche zu
  laden kann bei großen Installationen und mehreren Clients teuer werden.
  Die Teiltextsuche ohne neue Backend-Unterstützung ist akzeptiert; ausgelegt
  wird für bis zu fünf gleichzeitige Benutzer. Caching und Ressourcenbedarf
  sind noch zu klären; ein abgebrochener Scan darf nicht als vollständiges
  Ergebnis erscheinen.
- **A4 — Deployment-Spezifikation:** Die OpenAPI-Quelle im Repository liegt
  unter `docs`, während der Code einen Pfad neben `rest-api.js` lädt. Die
  Verfügbarkeit der ausgelieferten OpenAPI-Dokumentation ist vor einer
  automatischen Clientgenerierung zu prüfen; der GUI-Vertrag beruht nicht auf
  der Annahme, dass `/api/v2/openapi.json` in jedem Deployment verfügbar ist.

## 5. Architektur, Sicherheit und Betrieb

```text
Browser ── HTTPS ──► Keycloak (OIDC-Login)
   │                     ▲
   │ HTTPS               │ HTTPS; Code-Austausch / OIDC
   ▼                     │
Go-Web-GUI (Sitzung / Autorisierung / API-Client)
   │ HTTPS; eigenes Gateway-Token via client_credentials, read
   ▼
Semantic KNX Gateway REST API
```

### 5.1 Anmeldung und Backend-Zugriff

**Vertiefung folgt separat:** Der OIDC-/Keycloak-Abschnitt wird später anhand
des Projekts `phylax-syslog-viewer` ausgearbeitet. Die folgenden Festlegungen
beschreiben bis dahin den vereinbarten Rahmen; Details und Übertragbarkeit der
Vorlage sind noch nicht geprüft.

1. Ein nicht angemeldeter Benutzer wird zur Anmeldung bei Keycloak geleitet.
   Der Go-Dienst ist ein serverseitiger OIDC-Client und verwendet
   Authorization Code Flow mit PKCE (`S256`).
2. Nach dem Callback prüft der Go-Dienst die OIDC-Antwort einschließlich
   Signatur, vertrauenswürdigem Issuer, Audience, Ablaufzeit, `state`,
   `nonce` und PKCE-Bindung. Nur nach erfolgreicher Authentifizierung und
   Prüfung der konfigurierten Keycloak-Rolle bzw. Gruppe erhält der Benutzer
   eine GUI-Sitzung. Unbekannte oder fehlende Berechtigungen verweigern Zugriff.
3. Der Go-Dienst prüft die gültige Sitzung und GUI-Berechtigung bei jedem
   geschützten Request, einschließlich direkter Detail-URLs und
   Datenabfragen. Ein Logout beendet mindestens die lokale Sitzung; erneuter
   Zugriff erfordert eine gültige Anmeldung. Ob zusätzlich ein Keycloak-weites
   Logout erfolgen soll, ist im Review zu entscheiden.
4. Für Gateway-Aufrufe fordert der Go-Dienst unabhängig von der
   Benutzeranmeldung ein eigenes Token bei `/oauth/access` mit
   `client_credentials` und `read` an. Es darf nur nach erfolgreicher
   GUI-Autorisierung für geschützte Inhalte eingesetzt werden.

Das Gateway validiert derzeit eigene opaque Tokens und erhält über dieses
Verfahren weder die Keycloak-Benutzeridentität noch deren Rollen. Das
GUI-Zugriffsrecht wird ausschließlich im Go-Dienst durchgesetzt; ein direkter
Gateway-Client unterliegt nur dessen eigener Authentifizierung und
Autorisierung. Individuelle Datenpunktrechte und benutzerbezogene
Gateway-Auditierung sind nicht Teil dieses Vorschlags. Falls sie später
benötigt werden, sind gesonderte Backend-Änderungen für die Akzeptanz
geeigneter Keycloak-Access-Tokens oder einen echten Token-Exchange samt
Vertrauens- und Rechtekonzept erforderlich.

### 5.2 Sicherheits- und Betriebsanforderungen

- Gateway-URL und Credentials sind ausschließlich serverseitige
  Betriebskonfiguration; dasselbe gilt für Keycloak-Client-Credentials.
  Keycloak- und Gateway-Tokens bleiben serverseitig. Secrets, Tokens und
  interne Gateway-Antwortdetails dürfen nicht in HTML, Browser-Speicher oder
  Logs erscheinen. Der kurzlebige OIDC-Authorization-Code im Callback ist
  protokollbedingt ausgenommen und darf nicht protokolliert werden.
- Die Sitzung verwendet ein zufälliges, ausschließlich serverseitig zugeordnetes
  Session-Cookie mit `Secure`, `HttpOnly` und angemessenem `SameSite`-Attribut;
  Session-ID nach erfolgreicher Anmeldung erneuern. Sitzungen haben absolute
  und Inaktivitäts-Ablaufzeiten. Serverseitige Token- und Sitzungsdaten sind
  vor unbefugtem Zugriff geschützt und werden beim Logout gelöscht.
- `state` schützt den Anmeldefluss gegen CSRF; zustandsändernde GUI-Aktionen
  einschließlich Logout benötigen einen geeigneten CSRF-Schutz. Redirect-URIs
  und Rücksprungziele sind strikt auf vertrauenswürdige Ziele beschränkt.
- Ablauf und Entzug von Benutzerzugriff dürfen nicht unbegrenzt durch eine
  lokale Sitzung überdauert werden: Sitzungsdauer und Erneuerung bzw.
  erneute Berechtigungsprüfung sind explizit zu konfigurieren. Bei nicht
  möglicher Prüfung nach Ablauf des zulässigen Prüfintervalls kein Zugriff.
- Direkter Zugriff auf den Go-Dienst darf keine Authentifizierung umgehen;
  vorgeschaltete Proxys sind optional für TLS-Terminierung und dürfen nicht
  ungeprüft Benutzeridentität oder Berechtigungen über Header vorgeben.
- TLS-Zertifikate der Gegenstellen werden geprüft. Entwicklungsausnahmen
  müssen explizit konfiguriert und dürfen nicht produktiver Standard sein.
  Credentials werden extern bereitgestellt und nicht ins Repository aufgenommen.
- Serverseitige Behandlung und Ausgabe von API-Daten müssen gegen
  HTML-/JavaScript-Injection schützen. Aus Gateway-Links werden keine
  unkontrollierten externen Requests; nur konfigurierte Gateway-Ursprünge
  dürfen angesprochen werden.
- Tokenablauf wird serverseitig behandelt; Client-Credentials erzeugen ein
  neues Token und keinen vorausgesetzten Refresh-Token. Begrenzte Timeouts
  und kontrollierte Wiederholungen verhindern blockierte Anfragen.
- Ein Konfigurationsfehler, nicht erreichbares Gateway oder fehlende
  Berechtigung führt zu einem sichtbaren Fehler, nicht zu einem leeren
  Erfolgszustand. Betriebslogs enthalten Diagnoseinformationen ohne
  Credentials, Tokens und unnötige Datenpunktwerte.

Keycloak-Realm und -Client, berechtigte Rollen bzw. Gruppen, Sitzungs- und
Prüfintervalle, optionaler Reverse Proxy, Geheimnisverwaltung und
Ressourcenbudgets sind im Review zu bestimmen; bis dahin ist die Anwendung
nicht für ungeschützte Veröffentlichung vorgesehen.

### 5.3 Bereitstellung

Die GUI wird als Docker-Container bereitgestellt. GitHub-Workflows sollen
Images für `linux/amd64` und `linux/arm64` erstellen und veröffentlichen.
Registry, Image-Namen, Tagging, Release-Auslöser und Zielumgebungen sind noch
festzulegen. Diese Vorgabe beschreibt den Zielzustand; vorhandene Workflows
erstellen noch kein GUI-Image.

## 6. Qualitätsanforderungen und Abnahmekriterien

Die folgenden Kriterien definieren den vorgeschlagenen Abnahmeumfang; sie sind
noch keine Aussage über den Implementierungsstand.

| ID | Prüfkriterium |
|---|---|
| K1 | Eine Installation mit mindestens 101 Datenpunkten, darunter ein Mapping ohne aktuellen Zustand, zeigt sämtliche Einträge; eine Suche findet auch einen Treffer außerhalb der ersten API-Seite. Fehlende Seiten erzeugen einen Unvollständigkeitshinweis. |
| K2 | Liste und Detail verwenden dieselbe öffentliche Ressourcen-ID; direkte Detail-URL und Browser-Zurücknavigation funktionieren. Fehlende Werte werden nicht als `0`, „offline“ oder Fehler dargestellt. |
| K3 | Zahlen-, Binär-, Text-, Objekt- und Nullwerte werden wie in Abschnitt 3.3 behandelt; unparsebare Werte bleiben sichtbar. Ein DPT-Wechsel wird nicht unbemerkt als heutiger Typ interpretiert. |
| K4 | Nach Erfüllung von A1 liefern die vordefinierten und zulässigen freien Zeiträume bis zu einem Monat bei Ereignissen auch vor 24 Stunden und bei mehr als 100.000 Treffern korrekt navigierbare Ergebnisse. Ein leerer Zeitraum ist von einem unvollständigen Ergebnis unterscheidbar; zu lange Bereiche werden abgelehnt. |
| K5 | Zeitbereichsgrenzen und Anzeige sind bei Wechsel zwischen Sommer- und Winterzeit sowie für zwei unterschiedliche Zeitzonen eindeutig; ungültige oder mehrdeutige lokale Eingaben werden nicht still akzeptiert. |
| K6 | Tokenablauf, 401, 403, 404, 429, 5xx, Timeout und Teilfehler erzeugen die vorgesehenen Zustände; nach Wiederherstellung ist eine erneute Abfrage möglich. |
| K7 | Die GUI-Texte sind englisch. Die Hauptabläufe sind bei 320 CSS-Pixeln Breite und auf Desktop nutzbar; Bedienelemente sind mit Tastatur erreichbar, Fokus sichtbar, Diagrammdaten tabellarisch zugänglich und Status nicht allein farbcodiert. Ziel ist WCAG 2.2 AA für die GUI. |
| K8 | Anmeldung über Keycloak gewährt nur Benutzern mit konfigurierter GUI-Berechtigung Zugriff; ohne gültige Sitzung, nach Logout und bei fehlender Rolle bleiben direkte URLs geschützt. Ungültige OIDC-Antworten werden abgewiesen, Ausfall oder Ablauf der erforderlichen Berechtigungsprüfung führt nicht zu anonymem Zugriff. Browser und Logs enthalten weder Client-Secrets noch Tokens. Gateway-Aufrufe erfolgen ausschließlich mit dem technischen `read`-Client. |
| K9 | Bei sichtbarer Seite wird im Standardintervall aktualisiert, im Hintergrund nicht fortlaufend; Wiederaufnahme und manuelle Aktualisierung zeigen den Zeitpunkt des letzten erfolgreichen Abrufs. |
| K10 | Die GUI unterstützt bis zu fünf gleichzeitige Benutzer; die Teiltextsuche benötigt keine neue Backend-Suchfunktion. Konkrete Last- und Antwortzeitziele sind noch festzulegen. |
| K11 | GitHub-Workflows erzeugen und veröffentlichen ausführbare Docker-Images für `linux/amd64` und `linux/arm64`. |

Performance-Ziele für typische und große ETS-Projekte, Ereignisraten und
konkret unterstützte Browser sind vor der Implementierungsplanung anhand
realer Betriebsdaten festzulegen.

## 7. Review-Ergebnisse und offene Entscheidungen

1. **Umfang und Bedienkonzept:** 30-Sekunden-Polling ist akzeptiert. Für
   Gestaltung und Interaktion gelten die GUI-Richtlinien von
   `phylax-syslog-viewer` als Vorlage; deren konkrete Inhalte und notwendige
   Abweichungen sind noch zu prüfen.
2. **Verlauf / A1:** Zeiträume bis zu einem Kalendermonat sind akzeptiert.
   Offen sind der API-Vertrag und die Standard-/Vendor-Strategie aus #83 sowie
   die genaue Berechnung der Monatsgrenze bei Monatsenden und Zeitumstellungen.
   Die Ereigniszahl ergibt sich nicht allein aus dem Zeitraum.
3. **Semantik / A2:** Es werden nur die vom bestehenden Backend ermöglichten
   Zuordnungen berücksichtigt.
4. **Zugang / D3:** Keycloak-Details folgen in einem separaten Abschnitt;
   `phylax-syslog-viewer` dient als Vorlage. Realm, Client, Rollen bzw.
   Gruppen, Betriebsverantwortung und Sitzungsverhalten bleiben bis dahin offen.
5. **Last / A3:** Bis zu fünf gleichzeitige Benutzer; Teiltextsuche ohne neue
   Backend-Unterstützung ist akzeptiert. Anlagengröße, Ereignisrate und
   konkrete Performance-Ziele bleiben offen.
6. **Zeit und Einheiten:** Browser-Einstellungen sind akzeptiert; übliche DPTs
   und Einheiten sollen unterstützt werden. Die genaue DPT-/Einheitenmatrix
   und der Umgang mit nicht eindeutig gelieferten Werten sind noch abzustimmen.
7. **Betriebsmodell:** Docker-Images für `amd64` und `arm64` über GitHub
   Actions sind vorgesehen. Registry, Zielumgebung, unterstützte Browser und
   TLS-/Credential-Infrastruktur bleiben offen.

## 8. Grundlagen

- [Projektübersicht](../../../Readme.md) und
  [Architektur und Ressourcenmodell](../../../ARCHITECTURE.md).
- [KNX IoT OpenAPI](../../knxiot_api_openapi.yaml) und
  [API-Beispiele](../../../API-TESTING.md).
- [Aktuelles OAuth-Modell](../../oauth/current-api-auth.md) und
  [Zeitstempelkonvention](../../API_TIMESTAMP_CONVENTION.md).
- Implementierung: [API-Mount und Middleware](../../../src/api/rest-api.js),
  [Datenpunkt-Routen](../../../src/api/routes/datapoints.js),
  [Transformation](../../../src/api/routes/helpers/knx-iot-transform.js),
  [Event-Store](../../../src/storage/event-store.js) und
  [Paginierung](../../../src/api/routes/helpers/knx-iot-uuid.js).
- [Analytics-Erweiterungen](../REST_API_ANALYTICS_EXTENSIONS.md) sind ein
  gesonderter Entwurf und keine Grundlage für zugesagte GUI-Funktionen.
