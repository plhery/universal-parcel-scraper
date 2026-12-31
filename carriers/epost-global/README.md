# ePost Global

ePost Global ships US online sellers' parcels abroad: its processing centers sort them and hand
them to a delivering partner such as Spring's PostNL service, GLS, Royal Mail or DAI Post.
Tracked through the lookup its tracking page makes. Its tracker runs on PPX Track, which also serves
it on ppxtrack.com, so that name counts as ePost Global's.

## How it works

1. `direct`: one `POST https://epgtrack.com/TrackingShipment/ShipmentData` with the form field
   `id`, as the tracking page's script sends it. It needs no cookie, token, key, account or
   browser. The reply is an HTML fragment: one card whose click handler carries the shipment's
   details and scans as entity-encoded JSON, then the same scans rendered.
2. `retry`: one more try when the request fails to reach the site or hangs. The first try gets
   half of the budget.

- The tracker also finds a shipment by its partner's number. It answered USPS's `LV`, `RL` and `UM` items
  ending in US, and none of the `CH`, `LH` and `LS` ones asked, so detection names USPS for the first
  three and lists ePost Global in `origins`: it is asked while USPS knows nothing of the item or holds
  only its label.
- The card counts only when it echoes the number asked and its details' own number is that number.
- An empty card with "We haven't received any tracking updates" is the unknown-number answer;
  the tracker gives the same for expired numbers and for anything that is not a number. A card
  without details is inconclusive, and a page without a card is a changed reply. A shipment
  without scans is inconclusive with the reason `listed`: its details are the label's, so
  ePost Global holds it.
- Recognition makes the same request.

## Notes

- Rows ePost Global relays from its partner keep the partner's code, so codes collide: the map
  reads the wording. OSM Worldwide's codes name it, so its rows read as OSM's own tracker reads
  them. ePost Global's own wording comes first; a receipt after the parcel moved on is in transit,
  and a partner's announcement after shipping is no step back. ECMS Express's "Electronic manifest
  received" is the sender's data reaching ECMS's station, and USPS's "Pre-Shipment Info Sent to
  USPS" (MA), relayed after the hand-over to USPS, its label data, Maersk's "Lastmile Notice:
  Parcel data updated" (77531), and MailAmericas' label for its leg (OC-1) and checks of the
  buyer's details (SM): each keeps the stage before it and names no place.
- Label data a partner dates by its own clock can be listed above a later scan, as Maersk's "Shipment
  Data Received" (77538) above the hand-over to it: `last_status_text` tells the newest row that is
  not label data.
- On the airline leg before Maersk's network (EPGAR13 to EPGAR17), "Shipment is available for
  pickup at the local facility" comes in the minute of the destination airport's receipt and a day
  before customs clear the shipment: the forwarder's pickup there, read in transit, not the
  recipient's.
- After DPD's "Parcel returned due to an exception" (06), a hub or line-haul scan without a new
  round is the parcel on its way back: the later movements read as a return under way and the
  delivery as returned, as DPD's own tracker says.
- "Shipment in Transit to the ePost Global Processing Center" follows the shipping data by a
  minute on every parcel that has it: it is the label, not a scan. The shared wording rules read
  a universal provider's copy of it the same way.
- A processing center's receipt and shipping scans are on the center's own clock, as PostNL's
  label times for the same parcels show, so they take the zone of the center's state. A state
  split between zones gives none. Records Spring's PostNL service keeps without a country (the
  pre-advice, the manifest) are placed in the shipper's country or nowhere; they take the clock
  spring-gds reads them on, Amsterdam or UTC by code, with `time_zone_basis` `carrier`. PostNL's
  customs stamps, placed in the Netherlands, have the digits of PostNL's own feed: the clearance UTC's, the
  declaration and the duties Amsterdam's ([spring-gds](../spring-gds/README.md)). GLS's European
  network runs its tracking on Central European time, as [GLS Germany's](../gls-de/README.md)
  notes, so the rows ePost Global relays from it take Berlin's clock, even at GLS's gateway in the
  United States, whose zone would date its departure after the lookup. DPD's European network's
  rows, the customs release at Amsterdam among them, take Amsterdam's clock: DPD Germany's tracker
  dates the same scans to the second on Central European time, at DPD's Dutch gateway and at its
  French and German depots, and reading the place would put Amsterdam in New York State. Royal
  Mail's rows come from a British partner's feed, dated to the minute in no zone under the codes of Intersoft's
  [Intelligent Shipper](https://kb.intersoft.co.uk/hubfs/Intelligent%20Shipper%20Tracking%20SFTP%20Access%20Specification%20v2.4.pdf),
  so they take London's clock, even one placed in the United States; read on the processing center's
  clock, a Saturday's collection notice would come in the evening. The codes are the feed's buckets,
  not the scan: "Arrived in customs" comes as ISMI, a misrouted shipment. USPS's scans in the United
  States, relayed in capitals ("ARRIVED SHIP PTNR SITE, USPS AWAITS ITEM"), are on Central time wherever
  the facility is: beside USPS's own rows, the same scans in Utah, Arizona and California agree to the
  minute on that reading. A row that names the international service center ("ISC LOS ANGELES CA (USPS)") repeats the
  arrival in the center's own digits. Its flight and scans abroad have their places' digits. USPS's label data stamped at
  midnight is told by its day, as USPS's own tracker tells it. A partner's label is created in the minute the processing
  center receives the parcel: on that evidence Maersk's label and its last mile's data (70001, 77538) are in UTC, as in
  [Maersk's own reply](../maersk-ecommerce/README.md), and MailAmericas' label and checks (OC-1, SM) on Eastern time.
  A row that names its country by three letters ("Almere, NLD"), as Maersk's and the airline's do, is on that country's
  clock when it keeps one. Every other row keeps its
  wall clock: the data rows carry no place, and partners' rows are copied from the partner's feed
  in its own zone.
- The delivering partner is named for Spring's PostNL service, which spring-gds tracks under the
  same number, for DPD's European network ("DPD EU"), whose DPD parcel number ePost Global links to
  DPD Germany's tracker, for GLS's ("GLSEU"), whose parcels GLS Germany's tracker reads in any country
  through the group's service, once the recipient's postcode is given for a parcel number, and for partners the catalog knows by name whose link, if any, is their
  own. The partner's number is the delivery tracking number.
- Places are cut at their first word holding a digit, where partners put postcodes, depot
  numbers or street addresses; ePost Global's gateway "AMSTERDAM", where customs release the shipment, is given its
  country, since the name alone also stands for a town in New York State; the scan's ZIP code, or a British postcode at the end, follows as
  its own part. The recipient's postcode is `receiver_address`. The master air waybill and the
  shipper's reference are never read.

## Numbers

ePost Global numbers are `EPG` and digits, with no check digit. Current labels print fifteen
digits; an Amazon seller's forum post lists older ones of ten to thirteen. `epost-global-1`
claims the prefix with ten to fifteen.

`RRD` and fifteen digits is a shipment under the initials of RR Donnelley, whose international mail and
parcel business ePost Global took over: the tracker answers it as it does an `EPG` number. Few
shipments are known to carry it, so `epost-global-rrd` stays low and recognition asks the tracker.

A shipment sent on as USPS international mail can carry USPS's S10 code instead, ending in
`US`: the tracker files it under that code. Detection names USPS, the issuing post, for those
codes: USPS's tracker follows the parcel once it reaches USPS, while ePost Global's showed only
the label of one USPS was already moving. The adapter takes any code ending in `US`.

## Links

The tracking page reads a number from its path or its `id` parameter and looks it up at once, so
`epgtrack.com/{number}` opens one shipment. On ppxtrack.com it reads the `id` parameter, or the
number at the end of a shop's `/t/{shop}/{number}` page.

## Limitations

- No delivery estimate, delivery time, weight, service or sender, and no recipient beyond their postcode.
- Partners' scans keep the wall clocks ePost Global copies from them, except the rows whose clock the notes name.

## Testing

`EPOST_GLOBAL_TRACKING_NUMBER=... EPOST_GLOBAL_UNKNOWN_NUMBER=... npm run test:carriers:live -- carriers/epost-global`
