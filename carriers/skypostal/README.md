# SkyPostal

SkyPostal carries cross-border e-commerce parcels, many of them Amazon orders, from its Miami hub
to Latin America and hands them to a carrier in the destination country, keeping its own number
on its tracker. Tracked through the lookup its tracking page makes.

## How it works

1. `direct`, without a browser service: one `POST https://gtw.skypostal.com/api/secure`, sealed as the tracking page seals
   it. The body is `{"payload":"…"}`, the lookup
   `{"action":"asyncSingleTracking","trackingSearch":"{number}","lngCode":"ENG",…}` sealed with
   AES-256-GCM under a key PBKDF2 derives from a passphrase in the page's script. The `x-guid`,
   `x-skpdata` and `x-sdata` headers carry a fresh visitor id and the visitor's details sealed
   under half the id's MD5, and the lookup names the guest account the script uses for every
   visitor. It needs no cookie, session or browser. The reply is sealed the same way and holds
   the scans, newest first. The gateway's firewall turns away a lookup without the
   `x-turnstile-token` header the page adds from its Turnstile widget, so a host with a browser
   service leaves this request out.
2. `prindel`, first with a browser service, else after that refusal: Prindel, the courier that
   clears and delivers SkyPostal's parcels in Colombia, finds them under the same `SKAMZUS` number on its
   own page, `GET https://www.prindel.com.co/tracking/?code={number}`, whose HTML holds the steps with no
   bot check. A number it does not have reads "GUIA NO ENCONTRADA", as every parcel to another country
   and one still on its way to Colombia do: the page is asked then, or SkyPostal's refusal stays the answer.
3. `trawl`, when Prindel has no answer: the browser service opens
   `tracking.skypostal.com/?trck_number={number}&lng_code=ENG`, presses Search once the widget holds
   a token and passes on the reply to that one lookup, opened and cut to the scans' fields
   ([helper](../../trawl/skypostal-browser.mjs)). When the scans leave the number unnamed, it waits
   for the widget's next token, which takes a checkbox click, and asks the page's summary of the
   number alone. After three refusals of the widget in a row, lookups leave the page for half an hour
   ([PageRest](../../core/runner/pageRest.ts)).

- An unknown number is HTTP 200 with one row carrying error `10001`, "No information available".
  A 404 or a redirect is a moved route.
- The scans belong to one shipment, and one whose label is the number asked names it. Until the
  destination partner's scans arrive, the scans may carry only SkyPostal's own label. The adapter
  then asks the summary the page shows for several numbers (`shipmentSearchMultipleSkp`), which
  names the shipment's external number. That lookup takes several seconds, and on the page it
  needs a Turnstile token of its own. Only a summary row for the same waybill that names the
  number confirms the history; a summary the page could not get is a challenge, a throttle or a
  transport fault, never the history.
- The gateway allows twenty lookups a minute from one address, then answers 429 with
  `Retry-After`. It answers a request it cannot open with its own 403 JSON, which the adapter
  reports as a changed reply; any other 403 is a challenge.
- HTTP recognition makes the `direct` and `prindel` requests only. Browser recognition opens the page through
  the `trawl` step, unless the `direct` request was throttled, refused the number or broke.

## Notes

- Each scan's `entry_date_str` is a wall clock to the second, with no zone. The Miami scans are
  Miami's clock, and the destination partner's scans arrive in the partner's local time. One
  partner's scans came twice, from two feeds four hours apart, so those clocks stay `local_time`.
  SkyPostal's own steps after Miami (the flight, the landing and the customs entry minutes after it, at a
  station code) are on Miami's clock too, and the adapter dates them so: read on São Paulo's, its flights
  would take six hours instead of eight. The airline's hand-over to the ground operator (`DTP`), the
  release and the hand-over to the partner are on the station's own clock: on Miami's, SkyPostal's system
  would have written some down before they happened. Where the reply holds the operator's scan, the customs
  entry is the operator's too.
- A customs step dated after the partner's receipt is late paperwork: the scan stays, and the stage is the
  partner's.
- Because of those twin feeds, a delivery stands over a later scan of an earlier stage. A later
  problem or return stands over the delivery.
- SkyPostal's tracker relays Prindel's steps at the same second under codes and wordings of its own
  (`Ingreso a CEDI` is `TTC`, `Salida a Ruta` is `OFD`), and the `prindel` step gives them those, so a step
  read from both sites is one scan: `identity.ts` goes by its instant and code, since SkyPostal can name the
  parcel's destination where Prindel names the town of the step. `Recogida en Aduanas`, Prindel taking the
  released parcel from customs, is only on Prindel's page and keeps its words. Prindel's clocks are
  Colombia's. Its page starts in Colombia, so the history is marked as part of a longer one, and the heading
  above it, which can name a hold that no step tells, is not read.
- The description is SkyPostal's English wording and the code stages it. `DTP`, the airline's
  handover to the ground operator at the destination airport, and `PRH`, a partner's transfer
  hub, read as a delivery and an acceptance by wording, so their codes decide. So does `UCL`, the
  pickup point's hold ending with nobody collecting the parcel: a problem, not the missed delivery
  its wording reads as, since no attempt follows. `OTH`, seen as a hold's release, has no stage.
  Billing steps and the fuel surcharge are between SkyPostal and its client and are left out.
- Universal providers relay the Miami hub's steps without their codes. Rules scoped to SkyPostal
  in [core/status/scoped.ts](../../core/status/scoped.ts) read those wordings as the codes do,
  since the shared rules leave `DOCUMENTATION COMPLETE`, `RECEIVED` or `SHIPPED` open.
- The location is the partner's town when the scan gives one, otherwise SkyPostal's station code,
  such as `MIA`, in capitals as the reply writes places: a town a partner wrote in lower case, an
  airport code for one, is put in capitals.
- The country SkyPostal gives the landing, the customs and the hand-over abroad is
  `destination_country`. A stop between flights is not.
- The comment of a delivery, of a failed attempt or another problem, and of a parcel waiting for
  collection follows the wording in brackets, and a delivery's that names the person who took the
  parcel, as in `Entregue a …` or `Recibido por …`, gives `signed_by`. The other scans' comments are
  the hub's bag and manifest numbers and are not kept, nor are a courier app's name and version, the
  proof-of-delivery image and each scan's label.
- A scan's label is the number the parcel then travelled under: SkyPostal's own label at the hub,
  then the partner's. On recent shipments the partner's is the number asked, so there is no
  hand-off.

## Limitations

- No delivery estimate, weight or service, and no delivery time as an instant.
- The page's cargo view, for air waybills, is not read. A number the tracker knows only as an air
  consignment is inconclusive.
- The tracker also answers other references a shipment carries, which no rule claims.

## Numbers

SkyPostal's tracker and customers' complaints show two layouts. `SKAMZUS` and ten digits is
claimed by `skypostal-1`. `SP`, eleven digits and `BR` is suggested by `skypostal-2` at low
confidence, because it is seen only on older Brazil shipments. Recent shipments' hub scans carry
a label of `SP`, twelve digits and `BR`, which the tracker also finds a parcel by; `skypostal-3`
suggests it at low confidence. The tracker also follows Correios
international numbers for Brazil parcels; generic postal detection handles those. The samples
and their sources are in [`numbers.json`](numbers.json).

## Links

The home page's tracking box opens `tracking.skypostal.com/?trck_number={number}&lng_code=ENG`.
Older lookups used `tracking.skypostal.com/single-tracking.aspx?trck_number={number}`. The
library reads the number from both.

## Testing

`npm run test:carriers:live -- carriers/skypostal`, with `SKYPOSTAL_TRACKING_NUMBER` and
optionally `SKYPOSTAL_UNKNOWN_NUMBER` set outside the repository.
