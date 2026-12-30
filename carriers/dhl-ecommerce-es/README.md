# DHL eCommerce Iberia

DHL's parcel network in Spain and Portugal, formerly DHL Parcel Iberia, through
the gateway behind its customer tracking page. German DHL Paket is
[dhl](../dhl/README.md) and the Benelux network is
[dhl-ecommerce-nl](../dhl-ecommerce-nl/README.md).

## How it works

1. `direct`: `GET clientesparcel.dhl.es/LiveTracking.GTW/api/shipment-detail?number=…`,
   the request the tracking page makes for a shipment opened without a
   postcode. It returns one shipment with a newest-first scan feed. An unknown
   number is an empty 204, which is the only answer read as a missing parcel.
   The gateway's load balancer also sends some requests for a shipment it holds
   to a member that answers that empty 204 at once, so the adapter asks up to
   four times, with a short pause, while the budget allows, and reads absence
   only from a 204 every time.
   During maintenance the gateway gives every number that empty 204 while its
   other endpoints fail, so after one the adapter asks the number-free
   `api/banner` endpoint the page shows notices from: a 5xx there makes the
   lookup a maintenance error instead. A 503 for the shipment is checked the
   same way, as the gateway's outage when the banner fails too, and stays
   inconclusive otherwise.

## Notes

- CTT Express delivers consumer parcels in Spain and DHL eCommerce volumes in
  Portugal. This portal only knows shipments that entered through DHL and
  keeps the fuller history for them, including the scans before the handover.
  [ctt-express](../ctt-express/README.md) reads the others.
- The number is sent without a postcode: a wrong one strips the shipment
  header. An empty number is never sent, because the gateway answers it with
  an unrelated shipment.
- The gateway echoes the number it looked up. The answer is bound to that echo
  and to nothing else, so a licence plate or a CTT Express code is only
  accepted when it was the number asked for.
- Its firewall rejects a request with an HTML page under HTTP 200. That page
  is a challenge and never a missing parcel.
- Scans carry a short code, kept in [statuses.json](statuses.json) with the
  stage each one means. English wording is requested and returned as sent.
  Depot scans end in a preposition and are completed with the scan's town, as
  the page does. One sent without its code is recognized by that wording, and
  so is the delivering depot's receipt, sent without a code.
- A code missing from the list has no stage. The current stage then comes
  from the shipment's own status number.
- The shipment's data (`DOC`) can reach DHL after the parcel does. After a scan
  it keeps that scan's stage; alone it is the registration. A note that the delivery's
  instructions changed (`OBS`) moves nothing and keeps the stage before it too.
- A delivery stays the current stage when a notice follows it, but not when a
  later delivery round, failed attempt or arrival at a ServicePoint shows it came
  early: "Delivered" can be written minutes before the parcel starts to wait there.
- The scans after "Shipment being returned to sender" (`RT`) are the way back once one is
  at another place, and a delivery there is the sender's.
- "On its way to our DHL ServicePoint" (`ES`) straight after "Out for delivery"
  is the round taking the parcel there: out for delivery. After a failed
  attempt it stays in transit, and written after the arrival there it leaves
  the parcel waiting. The recipient's request for a ServicePoint
  (`SPO`), written at the minute of its result (`AS`) and listed after it, is
  put first.
- The weight is shown in kilos, and the page's product is the service. The country is that of the
  delivering depot's code: the page takes 71, 73 and 74 for Portugal, and Spanish depots carry
  their province's number.
- The day the page calls "Expected date of delivery" is the estimate while it shows one: not once the
  parcel waits at a ServicePoint, is delivered or goes back.
- While the parcel waits at a ServicePoint, the page asks to collect it before a day (`PickupDate`) and
  counts the day before that one as the last: that is the deadline.
- The page shows its own ten-character number for a shipment, whichever number was asked. That is the
  shipment's number, and the barcode of a shipment of one parcel is that parcel's.
- The `ServicePoint` block is the DHL ServicePoint shop, as the page's
  ServicePoint card shows it; the anonymous answer has no recipient address.
  While the parcel waits there, the pickup point is the shop's name, then its
  street, then postcode and town (the name alone without a street or town), beside its
  opening hours: a day listed without times is closed, as on the page. The point
  stays once the recipient collects the parcel there: a pickup scan (`RS`) on a
  shipment marked `DeliveredInServicePoint`. A door delivery never gets one.
- When CTT Express delivers the parcel, its label code is passed on as the
  delivery partner's number. The handover is a row without a code that links
  to CTT Express's tracker, read as in transit.
- A parcel from abroad also has a short number, two letters and eight digits. From Germany it is `DE`
  and any eight digits; for other letters detection suggests this carrier only when the last is a 0,
  since TNT Italy's and GLS Italy's numbers have the same shape.
- Ten-digit numbers overlap with DHL Express and other carriers, so detection
  only suggests this carrier and the portal's answer attributes the parcel.
  Recognition asks it about them for a lookup from Spain or Portugal once the
  other carriers miss them (`servedCountryLookupsOnly`, `lastResort`), and for
  any other only when a provider names DHL eCommerce Spain.
- `JJD` licence plates whose digits after `JJD` start with `000061`, `000062`,
  `000064`, `000268`, `000269` or `000368`, with fourteen more, are issued by this network, so
  detection selects this carrier. DHL Paket's tracker holds no record of those that stay in Spain and
  Portugal, and only part of the way of those that leave. This portal relays the round and the
  delivery abroad, so no partner is named for them.
  Twelve and twenty-two digits, other `JJD` plates and S10 numbers are accepted
  when the carrier is named and claimed by no rule here. DHL Paket's `C…DE` parcels to Spain
  and Portugal are proposed to this network as their delivery partner.
- The tracking page's shipment links are `ModificarEnvio` in Spanish,
  `ModificarMeuEnvio` in Portuguese and `ModifyMyShipment` in English. A pasted
  one gives its number and this carrier, and leaves out the postcode a link can
  carry after the number.

## Limitations

- Scans are local wall clocks without an offset, in a network that spans the
  Spanish mainland, the Canary Islands and Portugal. They are returned as
  local times and never as instants, so there is no delivery instant either.
- The place of a scan is a province or depot label. The registration scan is
  filed under head office and has no place.
- An empty answer also covers purged shipments; how long history is kept is
  not known.
- The ServicePoint's code and coordinates, the sender's reference, the origin and the
  number of parcels are dropped. The parcels of a shipment of several are not asked for: the page lists
  them on a second request.

## Testing

`npm run test:carriers:live -- carriers/dhl-ecommerce-es` checks that a
synthetic number gets a clean not-found. Set
`DHL_ECOMMERCE_ES_TRACKING_NUMBER` outside the repository to read a real parcel.
