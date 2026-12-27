# Posti

Finnish postal operator, including Finnish delivery of foreign-issued postal numbers. Tracked
through the anonymous consumer GraphQL flow behind [posti.fi/en/tracking](https://www.posti.fi/en/tracking).
Finnish-issued postal numbers are candidates for recognition through the same anonymous
lookup. The [UPU S10 standard](https://www.upu.int/UPU/media/upu/files/postalSolutions/programmesAndServices/standards/S10-12.pdf)
names the issuing country, not the deliverer, so the suffix alone never selects Posti. Registered
items do (`posti-own`): R and a letter, nine digits and FI, whose journey abroad Posti's tracker relays.
Posti's own 21-character parcel IDs, `JJFI` and seventeen digits, do select it.
An SSCC typed with its 00 identifier and carrying Finland's GS1 prefix 64 makes
Posti the first carrier asked when its check digit passes; other carriers share
twenty digits, so it stays a suggestion.
Foreign-issued numbers are reached through a `posti.fi` link, an explicit pick or routing.
SmartPosti, formerly Itella SmartPOST, is Posti's parcel brand in Estonia, Latvia and
Lithuania. Its sites run Posti's tracker on the same numbers, so its names, Itella among
them, and its `smartposti.ee`, `smartposti.lt` and `smartposti.lv` tracking links lead here,
as do the `itella.ee`, `itella.lt` and `itella.lv` track-shipment links that redirect to them.
DHL names Itella as its partner in Lithuania and Latvia, and its arrival scan there links
Itella's track-shipment page with DHL's number.

## How it works

1. `direct`:
   - `POST https://auth-service.posti.fi/api/v1/anonymous_token` (no body) returns an
     anonymous role token and an ID token. The session is cached until the earlier expiry,
     minus 30 seconds.
   - `POST https://graphql.posti.fi/graphql` runs `SearchShipments` with `PUBLIC_SHIPMENTS`,
     the identifier and English locale. Role token in `Authorization`, ID token in
     `X-Posti-Token: Bearer …`. No browser, cookie, key or page bootstrap.
2. `refresh`: after HTTP 401/403 or GraphQL `Unauthorized`, fetch a new anonymous session once
   and replay. Throttling, parser failures and other GraphQL errors are not retried.

Bootstrap, lookup and refresh share one cancellable 15-second budget.

## Notes

- The query in [adapter.ts](adapter.ts) selects the tracking fields, measurements, the pickup
  point's type, name, address, opening hours and pickup code, the delivery's method, signature and
  time, and the recipient's `delivery.destination`. Account and payment fields are not requested. An
  error confined to the delivery's fields or the point's hours leaves the rest of the answer standing.
- The recipient's name, when given, and address are read from `delivery.destination`, street
  lines first, then postcode and town. The pickup code is kept until the parcel is delivered or sent back.
- `delivery.time` is read as the tracker shows it while the parcel is still to come: a confirmed or
  chosen slot (`CONFIRMED`, `SELECTED`) from its start to its end, an estimate (`ESTIMATED`) by its
  day in Finland. The tracker heads a `DELAYED` one as the original estimate, so the estimate is
  withdrawn. `ESTIMATION_OF_DELIVERY_TIME_SELECTION` is when the recipient can choose a slot, not an
  estimate.
- `pickupPoint` is a service point: Posti's tracker shows it with opening hours and a map
  link built from its own `streetAddress`, `postcode` and `city`; the recipient's address is
  the separate `delivery.destination`. The tracker shows the point at any status, a planned
  one during transit included. Here `pickup_point` is given only while the parcel is ready
  for pickup, and after it is collected there (its last movement before the delivery made it
  ready for pickup): the point's name, then its street, then postcode and town, as the
  tracker lays them out, a private locker (`LOCKER_PRIVATE`) in the recipient's building included.
  Its `lastCollectionDate` is the pickup deadline while the parcel waits, and its `openingHours`,
  with the days that differ in `exceptions`, are given then too, on Finland's clock, which is that of
  the Baltic countries.
- `signatureRequired` is also true for an item collected at a pickup point, so it is read only for a
  delivery to the address (`DESTINATION_ADDRESS`) or left outside (`YARD`), the two whose tracker text
  depends on it.
- `displayId` must match exactly. Duplicate matches and multi-parcel overviews are rejected.
- Only an error-free `totalHits: 0` with empty `hits` is not-found; partial or malformed
  responses stay failures.
- An item without a scan whose main status only announces it is an answer without history with the
  reason `listed`. When the reply gives an estimate, a measurement or the recipient, the result
  keeps them. Recognition knows the item either way.
- Parcel-level enums (`status.main`/`subStatus`) and each event's English label are mapped
  independently. The main status wins even when its scan is missing, and past events never
  inherit it. The exception is pre-advice (`WAITING`, `ORDER_RECEIVED`): Posti keeps it until
  the item reaches Posti, while an inbound item already moves under the origin post's scans
  ("Item has departed from country of origin"). There the newest scan that shows movement
  (acceptance, transit or customs) sets the current stage.
- Pickup availability is not delivery. Transport back to the sender reads as an exception, as do
  the scans after "The item has been returned to the sender", which Posti writes as the item
  leaves for its sender, while the item's status says it is a return; `RETURN_DELIVERED` is the
  completed return, whose last delivery is the item back with its sender. Notifications prove no movement and pre-advice only registers the item, but the request to declare the
  item and the reminder to clear customs read as customs: the item waits on them.
- Posti publishes its [events with their labels and reasons](https://api.posti.fi/tracking/7/events.json).
  The list settles the labels no sample shows: an item handed to an outlet waits there for the recipient, one
  handed to a terminal or delivered in part is still on its way, and one that could not be collected from its
  sender is only registered. Messages, chosen pickup locations and customer service cases have no stage.
- `reasonDescription` follows the event's label as a sentence of its own and is never used to
  classify. Most only say what the label means; the one beside the label for an item's return, a
  problem or customs tells why this item waits, and is its reason while that is its state: on the way back from the return's label on, or while the
  problem is the newest scan when no label starts it. A scan stored with the two run together keeps its row. The parcel app's review
  (`statusMap`) reads the label at the start of a stored wording, never the reason.
- Registration labels describe repeated handling during transport. Country arrival and
  readiness for delivery remain transit until a scan identifies the delivery round.
- A receipt after the item moved, as Posti receiving an item from abroad for transport after the
  origin post's sorting and dispatch, is part of its way and reads as transit. So does the
  parcel while the main status says `RECEIVED` for it.
- A scan outside Finland has `city` "ULKOMAILLA" ("abroad") or "Skannaus ulkomailla IPS" ("scan
  abroad"), untranslated. It names no place, and neither events nor the shipment carry a country the
  public query can read, so such a scan has no location. Nor has a scan whose `city` is "Posti
  kuljetus" ("Posti transport"), also written "Postikuljetus", on the road between two sites, or
  "NTF Notification Tool", on a message to the recipient. The app's scan-identity policy lets a scan
  stored with such a label keep its row once it loses it, provided its instant, wording and known
  stage agree. A scan at a site of SmartPosti's network abroad has the country ahead of it
  ("-LT-Kaunas", "-EE-SmartPosti Estonia") and is shown at "Kaunas, LT" or "Estonia".
- Only timestamps with explicit offsets are kept; missing or ambiguous times stay unset.
- Posti's copies of the origin post's scans in the country of origin ("Item is in transport in
  country of origin", "Item has departed from country of origin") name no place and carry that
  post's wall clock under Helsinki's offset: Poczta Polska's, La Poste's, Posta Shqiptare's and
  Deutsche Post's own scans, and bpost's as JS Express relays them, fall an hour later, to the
  minute, and China Post's acceptance and export customs hours earlier, at the same wall clock. On
  an item from Poland, France, Albania, Germany, Belgium or China they are read on the clock of its
  capital, Beijing's for China. Other posts' items keep the time Posti states until another source
  confirms theirs. The app's scan-identity policy lets a copy
  stored on Helsinki's clock keep its row.
- Measurements need a known unit and a positive finite value.
- Main status enums come from Posti's public parcels bundle
  (`cdn.posti.fi/omaposti/parcels/public/remoteEntry.js`). Endpoint discovery started from
  [hatlabs/posti-cli](https://github.com/hatlabs/posti-cli) (MIT); code and fixtures here are
  independent.

## Limitations

- No destination country: the public query has no such field, so a parcel sent abroad ("on its way to
  the destination country") has only its recipient's postcode and town.
- No sender name: the public search does not expose it.
- Old parcels past Posti's retention return not-found, as on Posti's own tracker.

## Testing

`npm run test:carriers:live -- carriers/posti`. Without env vars it checks
two not-found cases; set `POSTI_TRACKING_NUMBER` to also check a real shipment.
