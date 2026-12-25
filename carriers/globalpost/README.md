# GlobalPost

GlobalPost is Auctane's cross-border consolidation service, sold through ShipStation in the
United States and the United Kingdom. It collects parcels at its own facilities and hands them
to a national post or courier in the destination country, whose number the tracker also shows.
Tracked through the page its tracker renders for one number, in the browser service.

## How it works

1. `trawl`: TRAWL opens `https://www.goglobalpost.com/track-detail/#t={number}`, the address the
   site's tracking form opens. The page's script asks GlobalPost's API for the number in the
   fragment and renders one card from templates of the same markup: the newest status, the
   route, the GlobalPost number, the final-mile partner and its number, the service and the
   scans, newest first under a heading for each day. The parser drops the templates first.

- Cloudflare checks every request to the site, the API's included, so there is no direct step;
  without the browser service a lookup is a challenge and sends nothing. After three refusals of
  the browser in a row, lookups leave the page for half an hour
  ([PageRest](../../core/runner/pageRest.ts)).
- A number the tracker holds nothing for sends the browser to its search page with
  `status=not_found` and the number in the fragment. The page shows its notice and clears the
  fragment; since the browser asked for that number alone, the notice shown at the bare address
  answers for it, by its wording: not found, too many searches (a rate limit) or tracking
  unavailable (the tracker's own failure). Another notice, status or number, or a page without
  a notice, is inconclusive, and a page elsewhere a moved page. The browser waits for the card or
  the notice; a page still waiting for the API is inconclusive, and a bot check's page a
  challenge.
- The card counts only when its id and the GlobalPost number it shows are the number asked; a
  page for another number or for several parcels is inconclusive. The tracker also opens a
  parcel by its partner's number, but the adapter asks only for GlobalPost's own numbers.

## Notes

- Scan clocks are wall clocks without a zone, on the clock of the place that scanned, and the
  page's order stands. On a parcel sent from the United States, the scans on its way out whose
  place settles that clock get its state's zone. GlobalPost's facility scans at ePost Global's
  processing centers, written "Town ST", are ePost Global's own to the minute, on the center's
  clock. Those at a facility Asendia runs ("Bell, CA") have the digits of Asendia's own feed,
  which are UTC: read on the town's clock, the arrival came eight hours after Asendia's row of it.
  Another facility written "Town, ST" keeps its wall clock. USPS's scans
  match Canada Post's and Japan Post's times for USPS's exchange offices. A scan at a facility
  USPS names counts anywhere on the way out, and one at a town written "TOWN,ST" only before
  GlobalPost has the parcel, since posts abroad write their towns the same way.
- A state with two clocks gives no zone, nor does a code that also names a single-clock
  country, such as IL, unless the town is the state's. Midnight sharp is a day without its
  time and is told as that day alone. The registration, scans without a state, the delivery
  abroad and a return keep `local_time`: Canada Post's scans name no province, and partners'
  scans relayed through Asendia come on the partner's clock or in UTC. The newest scan's
  instant is the last update.
- When GLS's European network delivers, GLS's rows from its gateway abroad ("US ORD gateway") on
  keep GLS's clock, Central European time wherever the depot is, as GLS's own tracker and
  ePost Global show the same rows; the gateway's town would date them hours off.
- GlobalPost relays its partners' scans in its own wording, without codes; the wordings are
  mapped and any other goes to the shared wording rules. Arrival at a GlobalPost facility is its
  acceptance, unless a scan in transit came first, as USPS's on the way there or GlobalPost's own
  row: the parcel then stays in transit rather than step back. Cleared customs puts the
  parcel back in transit. A registration listed after the parcel moved is no step back. A
  scan's wording can carry the tracker's note that updates may take time; the map reads the
  wording before it, and the description keeps both.
- Places are cut at their first word holding a digit, where the page puts the shipper's ZIP
  code or a facility's cut-off one. "Not Available" is no place.
- The final-mile partner is named only when the catalog knows its exact name and its link, if
  any, is its own; otherwise only its number is kept. The partner's number is the delivery
  tracking number; a USPS routing barcode loses the ZIP code it opens with.
- A parcel sent back to its sender ends with "Delivered", and the page's heading puts that
  delivery at the recipient's town. The scan's own place is the sender's town, as Canada Post's
  return scans for the same parcel confirm. A delivery scan at the sender's town, when sender
  and recipient are in different countries and towns, is `returned`.
- The service and the destination country are kept, and the recipient's town is `receiver_address`.
  The shipper's town, read to tell a return, their country, read for an `SDC` number's origin, their
  ZIP code and the progress rail are not.

## Numbers

GlobalPost's own numbers start with `GP`, four letters naming the service and ten digits, and
end with `US` or `GB` for the origin; `globalpost-1` claims that layout, which no other carrier
uses. Older parcels carry `SDC` and fifteen digits, which the adapter accepts but which are too
rare in public sources to claim. The tracker also finds parcels by USPS-issued S10 numbers on
some services and by the final-mile number; postal detection routes those to their carrier, and
the adapter does not ask for them.

## Links

The tracking form opens `goglobalpost.com/track-detail/#t={number}`; older links use `t` in
the query on `goglobalpost.com/track-detail/` and `goglobalpost.com/track/`. The library reads
the number from all three.

## Limitations

- No delivery estimate, delivery time, weight or proof of delivery.
- A return delivered at a place other than the sender's town, or without a place, stays
  delivered; the page has no return wording.
- Expired parcels get the unknown-number answer.

## Testing

`npm run test:carriers:live -- carriers/globalpost`, with `FLARESOLVERR_URL`,
`GLOBALPOST_TRACKING_NUMBER` and optionally `GLOBALPOST_UNKNOWN_NUMBER` set outside the
repository.
