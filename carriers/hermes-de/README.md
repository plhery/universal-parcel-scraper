# Hermes Germany

Hermes Germany (myHermes) parcels, tracked through the anonymous recipient
service the public page calls. Hermes Einrichtungs-Service (furniture) is
[hermes](../hermes/README.md). The former Hermes UK domestic service is
[evri-uk](../evri-uk/README.md), and its international service is
[evri](../evri/README.md).

## How it works

1. `direct`: `GET https://api.my-deliveries.de/tnt/v2/shipments/search/{number}`
   with `X-Language: de` for a lookup whose `language` is German and `en`, as the
   page's English route asks, for any other. Codes, clocks and places are the same
   in both, and a scan stored in one language takes the other's wording in place,
   matched by its code. HTTP 404 is a clean not-found; any other error status
   stays an upstream error.

The response must contain exactly one parcel whose `barcode` equals the
requested number. A 14-digit number the search answers with one parcel under
another barcode is a reference instead, which the search resolves to its parcel
as the tracking page does: tracking takes that one parcel and names its barcode
as `canonical_tracking_number`. The barcode check digit does not tell a
reference from a barcode: one reference in ten passes it, as a Deutsche Bahn
luggage order did. Recognition still needs a reference's barcode
itself, since a reference proves no ownership of the number. A barcode asked with
a leading zero too many is answered under the barcode itself, the parcel's own
number, which tracking and recognition take the same way when the barcode passes
its check digit. `hermes-de-padded` offers Hermes for two zeros and thirteen
digits, the form the public samples show, when that check passes. Exact
`(time, parcelStatus)` duplicates are dropped, and rows are sorted newest first.
Timestamps are read with their own offset (falling back to `Europe/Berlin`) and
stored as UTC. Hermes's own scans carry UTC to the millisecond: a summer scan
at 14:00 German time reads `12:00:00.123Z`. A partner's scans abroad come in
whole seconds or minutes (`12:00:00.000Z`) and are read as UTC too, as the
tracking page shows them in the visitor's zone like Hermes's own.

## Notes

- Hermes Borderguru, the Hermes Group's cross-border unit, drew its services from Hermes
  Germany, and universal providers name it beside myHermes for Hermes Germany's own numbers, so
  that name is an alias.
- Barcodes shared with Evri remain ambiguous across services. Longer Hermes
  barcodes retain their existing recognition. Numeric detection uses the
  published checksum as a preference, since other carriers can pass it too.
  Fourteen digits from `022` that pass it are the Hermes network's: no other
  carrier's sample starts that way, so `hermes-de-022` puts Hermes Germany
  first for them wherever the parcel comes from. `hermes-de-007` does the same for the fifteen
  digits from `007`, a padded barcode whose GS1 check digit FedEx's fifteen digits carry too.
- A 14-digit number that fails that checksum and still finds a Hermes parcel
  is a reference when the parcel comes back under another barcode, which
  `canonical_tracking_number` names; detection leaves references out on
  purpose. Only a parcel whose own barcode fails the checksum questions it.
  Change `hermes-de-2` only once a second such barcode turns up, and first
  look for what the two share, such as a leading range with its own check.
- Hermes Gepäckversand, the luggage service Deutsche Bahn offers its
  travellers, is tracked by its order number, as its
  [FAQ](https://www.myhermes.de/deutsche-bahn-gepaeckservice-faq) says. The
  label with the barcode is printed only when the luggage is handed over. The
  search resolves the order number like a reference, to a piece whose
  `parcelAttributes.parcelCategory` is `LUGGAGE`; Hermes's own scan text then
  speaks of luggage. Detection leaves order numbers out like other references:
  they are plain runs of digits that other carriers print too.
- Stages come from the `parcelStatus` enum, no carrier wording rules. The enum
  is stable, and wording would only add a chance to be wrong. The enum was read
  from the carrier's public bundle `gcp-prd.my-deliveries.de/tnt/bundle/tnt-bundle-v2.js`.
- Hermes's depots and ParcelShops are placed in Germany. A partner abroad
  (`INTERNATIONAL_…` codes) names its depot and then its country, "prepared in
  EXEMPLEVILLE for further shipping (France)", so its depot is placed there.
- The sender's drop-off at a ParcelShop (`PARCELSHOP_DROP_OFF`) reads as accepted,
  like a drop-off at another network's parcel shop: the shop takes the parcel in
  for Hermes. The driver's collection from the shop follows it.
- Hermes taking a parcel over (`TAKEN_OVER_BY_HERMES`, `HANDED_OVER…`) is its acceptance, unless
  the parcel was already on its way to Hermes from abroad (`INTERNATIONAL_TRANSIT`): a
  cross-border line carried it there, so the takeover is the line's hand-over, in transit.
- A row with an unknown code carries no stage of its own: the shared wording
  classifier reads its text. As the newest row, with nothing saying delivered,
  it reports the shipment as `unknown` with the history intact. Defaulting to
  `in_transit` could hide a new failure code.
- Every row keeps its `parcelStatus` as `provider_code`. A row with
  `historyText` only changes stage when its code is mapped. A row without that
  text takes the code's own description instead of "Hermes tracking update",
  which changes its stored identity, so [identity.ts](identity.ts) keeps it at
  the same instant by its code.
- `parcelAttributes.delivered` is a second delivery signal, so a delivery
  reported under a code we don't know yet is still recognised. It counts only
  when the newest row is unmapped or reads as delivered: Hermes also sets it on
  a return delivered to the sender, which stays returned.
- The partner's sort (`INTERNATIONAL_SORTED`) within half an hour after the shop abroad reports
  the parcel ready for collection tells that receipt again. It is a notice that keeps the parcel
  waiting at the shop.
- A parcel abroad its recipient did not collect from the parcel shop
  (`INTERNATIONAL_PUDO_NOT_COLLECTED`) goes back to the sender. A later
  `INTERNATIONAL_DELIVERED` records a hand-over on that return journey. The shipment stays
  at the exception stage until the sender receives it.
- `RETOURE_*` codes follow a return parcel. A customer's own return is announced,
  dropped off at a ParcelShop (accepted, not yet returned), sorted at a hub and taken out
  for delivery to the merchant. After a failed delivery or a return to the sender, its
  sorting and delivery round are an exception.
- Vinted's sales abroad travel through Hermes as returns to Vinted's hub in the
  buyer's country, "Vinted - FR". Their hand-over to that hub (`RETOURE_DELIVERED`)
  passes the parcel on to Vinted's delivery there, so it reads as in transit
  rather than returned.
- Abroad, a partner such as PostNord, InPost or Correos delivers the parcel.
  The tracking page links the partner's tracking page as the international
  delivery partner (`viewParameters.internationalTrackingLink`). When the
  catalog's link rules read a carrier and its number from that link, on a host
  of that carrier's own links, they become `delivery_carrier` and
  `delivery_tracking_number`. A number's shape alone names no partner, since
  any host can carry one. The link is never followed.
- `EDL_BOOKED_DROPOFF`, `EDL_BOOKED_PARCELSHOP`, `EDL_BOOKED_DAY` and
  `EDL_BOOKED_NEW_ADDRESS` are dropped: they are the recipient's delivery
  preference (a safe place, a ParcelShop, a delivery day, another address), not
  a movement, and as the newest row they would move the parcel backwards.
- `DELIVERY_ABORTED_LACK_OF_TIME`, a round that ran out of time before the
  parcel, is in transit: nobody tried the recipient, and the next working day's
  round carries the parcel again.
- A Hermes Box is a pickup locker: the recipient asks the tracking page for a
  pickup code and takes the parcel out within 72 hours, as the
  [Hermes Box terms](https://www.myhermes.de/content/pdf/hermesbox_nutzungsbedingungen.pdf)
  say. Its own codes are `HBX_DEPOSITED_BY_DRIVER`, ready for pickup, and
  `HBX_COLLECTED_BY_CUSTOMER`, delivered. `DELIVERED_PARCELBOX` is ready for
  pickup too, and so is any other newest row that reads as delivered while the reply's
  `viewParameters.readyForParcelBoxCollection` is true, the flag the page
  shows its pickup-code form for. The delivered flag does not override
  either. A box delivery becomes delivered once a collection row follows it
  or, for `DELIVERED_PARCELBOX`, Hermes sets that flag to false.
- `pickup_point` is the ParcelShop or Hermes Box holding the parcel, or the one
  the recipient collected it from: the point's name, street and town from the
  reply's `address` block, read only when its `addressType` is `PARCELSHOP` or
  `PARCELBOX` and the newest row says the parcel waits there or was collected
  there. A booked shop the parcel never reached gives none, and once a box is
  emptied the block keeps its country alone.
- `pickup_hours` are the `businessHours` of the same block while the parcel waits
  there: weekdays from Monday (1), each with its hours or `closed`. A weekday the
  list leaves out is unknown.
- The estimate is `forecast`, two UTC instants (`deliveryTimeFromUTC`,
  `deliveryTimeToUTC`). Ends spanning a whole Berlin day give that day, a
  narrower slot within one day `expected_delivery_from` and `expected_delivery`
  on Berlin's clock, and ends on two days those days. A delivered or returned
  parcel has none.
- After a first or second round without the recipient, or one that ran out of time, Hermes writes
  that the next follows on the next working day: that day, Monday to Saturday, is the estimate
  unless the forecast names it or a later one. The fourth round's "is sent back to the sender" is not
  always the end: further rounds to the recipient can follow.
- Display text is `historyText`, with the mapped milestone description as
  fallback. The row's `status` field only holds generic buckets
  (`HAPPY`/`FINISHED`).
- Rows have no location field, so the place comes from the wording, in either
  language: the depot that took the parcel over or prepared it, the destination
  region, the destination country abroad, or the town of a ParcelShop's address
  on a ParcelShop row. Hermes's own depots and ParcelShops are in Germany, so
  their places end with it. No other address in the wording is read. A
  partner's German rows are read like its English ones, the country in brackets
  after "für den Weiterversand vorbereitet" or after "im Zielland"; no live
  German partner row has been seen.
- Any other `address` block names the recipient and their address, a neighbour's
  too: the page heads that address with the neighbour who took the parcel, from
  `neighbourFirstName` and `neighbourLastName` (`signed_by`). For a parcel left at
  a safe place the block gives the address alone.
- `atg.companyName` is the sender, except when `parcelAttributes.directionEnum` is
  `RETURN`: the page then gives that company as the address the parcel goes to.
- The postcode-protected endpoint that returns the delivery address is not
  called: this carrier asks for no postcode.
- `HermesGermanyTrackingError` keeps its name and 404 status: the host's grouped
  live suite asserts both.

## Limitations

- A row whose wording names no depot, region, country or ParcelShop has no
  location.
- A partner whose tracking links have no catalog rule, Austrian Post's for
  one, or a link to a home page leaves the partner unnamed.
- History expires: an old delivered number answers 404, shown as not found.
- Hermes answers 403 to some networks, including GitHub runners.
- The recipient's delivery preferences in the payload are not read.

## Testing

Live coverage is in `testing/expandedCarriers.live.test.ts` (no env vars). It
accepts history or the 404 expiry, and skips on a 403/429 network block.
