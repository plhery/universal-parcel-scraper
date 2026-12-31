# NACEX

Tracks composite agency/shipment references through the anonymous Spanish portal,
on its domestic and international detail pages, which share one layout. Other
reference formats use universal providers.

## How it works

Each lookup opens a fresh anonymous session, submits the agency and shipment
fields, then follows one identity-checked redirect to the detailed scan table.
The returned shipment label and agency/shipment details must match. The legacy
external link shows a reduced view; it is used for public links, not retrieval.

While a parcel waits at a NACEX point, the scan that left it there links the point
by its code. One more request, the page's own
`POST /irDatosNacexShop.do?IDENTIFICADOR={code}&tipo=JSON`, gives the point's name
and address, the `pickup_point`, and its opening hours. It gets four seconds at most, and the parcel is
answered without it when it fails. The record's tax number, contact person,
telephone and e-mail address are never read.

## Notes

Public scans sit under calendar headings without a clock or zone. Each scan keeps
its heading's day as a date-only `local_time`, with no invented clock or midnight; a
heading that is not a date stays provider text. The headings name
the month in the request's language, English without one. Scans retain
their source order, including repeated descriptions on the same day. Unknown
current wording cannot inherit an older delivery. A delivered summary must agree
with the newest mapped physical scan; contradictory responses are rejected.

The block above the history dates the delivery without a year: "FECHA DE ENTREGA" and
"Hora entrega". The delivery scan takes that time as a wall clock when the block's day
is its own; the zone is deduced from the places of the scans around it. Before delivery
the block shows "FECHA ESTIMADA DE ENTREGA" with a latest time, "Hora máxima". Its day,
in the year nearest the history, is `expected_delivery`, also once it has passed without a delivery, as
on the page. The day of a missed visit is over, as is a passed one of a parcel that reached a point or whose incident closed
without success, also once it moves again. None holds beside such an incident or on the way back. A note beside an incident is the reason it waits, unless it is a label of NACEX's own. The latest time has no stated zone and is
not kept.

A shipment booked online is accepted at the agency's web channel (`WEB` as
its place) and notified the same day, before or after that acceptance; NACEX
has no collection scan, so the booking registers the shipment until its first
transit scan. Notices (`Notificado`, or an administrative note) record a
message, not a movement: they keep the stage of the scan before them, and only
a first notice registers the shipment. Agreed redeliveries, address changes and pickup point
redirects resume delivery, as does the agency's handling of an incident that warns of a
delay ("Gestión de servicio, posible demora"); requests to contact the agency and incidents
closed without success are problems. A parenthetical agency or pickup point code after
a label is dropped. A history row with no text at all, an empty label NACEX can print between
two scans, is skipped; a label that is present but malformed still fails the page. When such a
row is the newest, the summary that repeats it is empty too, and the newest scan with a label
gives the current status.

A movement scan's depot locality is its location. A platform's locality is its town after "PLAT", in one word cut to
twelve letters ("PLATMADRID") or after a full stop ("PLAT. VALENCIA"); the location leaves "PLAT" out. NACEX cuts a few
towns' names short ("VIANA DO CASTEL"), which the location gives in whole, since the map finds none or another town.
"Solucionado sin OK" with the note "Devuelto" is an incident closed with the parcel on its way back to the sender.
The detail's "Servicio" is the service. The text after a delivery's label names who took the parcel, cut to twenty letters,
and is `signed_by`; the detail's "Firma/sello" is, where it gives the same name in full or the label gives none. An incident's note or instruction follows its label in
brackets, "Ausente (PORTAL CERRADO)", is the `waiting_reason` while the incident stands, as is a later note that the attempts are used up, and the [identity policy](identity.ts) lets such a scan
take over the row stored without it. The note of an agreed delivery ("Solución de entrega concertada") is the `delivery_note`
too, unless it only says that an incident was dealt with. The agency's code before a note, the shipment's
reference, its number of parcels ("Bultos"), the page's phone field and the town of a notice, the sender's, are left out.
A negative requires the portal's explicit no-shipment result after submission;
empty pages, generic HTTP errors and missing histories remain inconclusive. While the site is down for
maintenance it answers with a notice, "Aviso importante: mantenimiento web", under HTTP 200: an outage.

Links to nacex.es's home page and its `seguimiento` pages name NACEX; its other
pages name none.

## Testing

Set `NACEX_TRACKING_NUMBER` to an authorized real reference and optionally
`NACEX_UNKNOWN_NUMBER` to a valid-looking unknown reference, then run
`npm run test:carriers:live -- carriers/nacex`.
