# Techlink

Techlink is 智禾国际物流(深圳)有限公司 (智禾), a Shenzhen cross-border forwarder whose site is
techlinksz.cn, with special-line small-parcel services to Europe and the United States. Its
parcels reach the destination country's courier, which prints its own number; CJ Packet
ships some of its parcels on Techlink's line. Tracked through the lookup its tracking page makes.

## How it works

1. `direct`: one `POST http://api.techlinksz.com/api/trackinfo/` with the body
   `{"order_nums":"{number}"}`, as the tracking page sends it, with no cookie, token or key. The
   API answers over HTTP only. A lookup that does not reach it gets one `retry`.

- The JSON reply has one entry per number asked, with the scans newest first in `track_list`.
  The entry and every scan must name the whole number asked.
- An order the tracker does not have has no scans and the entry's `msg` is `无订单信息`, which
  is not found. An order it has before its first scan has none and `success`, which is no
  history.
- Each scan has a code (`Warehousing_Packed`), which stages it, English and Chinese wording,
  the wall clock in `actual_time`, a place given as a country code, both countries and the
  last-mile number.
- A code ending in `_Other` stands for a family. Abroad its rows are the delivering partner's
  scans in the partner's words: iMile's in Italy, J&T Express Australia's, YWE's, SpeedX's,
  SwiftX's and USPS's in the United States, and the round of Freightways' couriers in New Zealand. USPS's come with its own sentence after an arrow
  ("Arrived at USPS Facility -> Your item arrived at …"), and USPS's map reads the scan before
  it. SwiftX's failed delivery comes with the driver's note and SwiftX's help line after it, and
  SwiftX's map reads the failure before the note. Their own maps read such a row whatever centre or reason it names, and the sentence
  decides over the family: a failure's code on an out-for-delivery line is a new delivery round.
  Where SpeedX's or USPS's delivery says it left the parcel is the `delivery_note`.
  A failed delivery's code (`DlvFail_…`) is read by its sentence the same way, since the round
  after the failure comes under it too.
  The pickup code (`AvailableForPickup`) is read with its wording as well: Swiss Post's arrival at
  the office that delivers the parcel comes under it, hours before a mailbox delivery.
  J&T's pickup in Australia is Techlink's handover, in transit, not the parcel's acceptance.
- Techlink's own records are on Beijing's clock: the order's electronic information, which has
  no place, and the warehouse scans in China. So are a scan abroad worded with its centre in
  brackets (`【…】Received.`) and the flight's landing at the destination airport
  (`InTransit_Arrival`): read on the destination's clock, such scans came hours after a lookup
  that returned them, and no flight to the United States would land within twenty hours of the
  departure Techlink dates in China; on Beijing's clock most take nine to sixteen. A few landings
  in Canada and the United States are on the destination's clock: Beijing's would put them within
  hours of the departure, sooner than any flight, and JiaYou lists one at the same digits on
  Toronto's. Such a landing keeps `local_time`. J&T Express Australia's scans of a parcel bound for Australia are on
  Sydney's clock whatever state the depot is in: J&T's own instants for them are those wall
  clocks at Sydney's offset, an hour more than a Queensland depot keeps in summer. A history
  needs one of J&T's own sentences for that: "Your parcel has been delivered." alone is any
  carrier's. SwiftX's scans at its own sites in the United States, which it names by an airport's
  code ("LAX HUB", "LA_SFO Warehouse"), are on that airport's clock, as SwiftX's tracker states
  each site's offset: read on one clock, scans at Pacific sites reached Techlink's tracker three
  hours later than those at Atlantic sites. A site whose code is no airport's and a recipient's
  town follow the scans around them. The scans in New Zealand of an import Freightways Global clears,
  labelled `NZC` or `PHC` and nine digits, are on New Zealand's clock, the landing too: they are the
  rows of its page, whose customs clearance is what Techlink calls the arrival. Royal Mail's scans in the United Kingdom, all
  "Shipment in Transit", are an hour behind UTC: each has the second of one of Royal Mail's own, an hour later.
  Any other scan keeps `local_time`.
- The last-mile number is returned as `delivery_tracking_number` with the destination country.
  The reply does not name the carrier; the shared hand-off proposes the destination's post or
  the carrier whose numbers have that shape. An `NZC` or `PHC` label bound for New Zealand goes to
  Freightways Global, whose page follows it from the label to the delivery.

## Limitations

- No estimated delivery, weight or service name.
- The zone of another partner's scan abroad in plain words is unknown, and it keeps its wall clock.

## Numbers

Its waybills are ZHPHD, the date as six digits, six more digits and ML. A sample on TrackShip's
Techlink page and parcels Techlink's tracker answered share the layout, and no other carrier's
rule takes it, so `techlink-1` has high confidence. CJ Packet's tracker finds such a parcel
too, under its own CJ Packet number, so CJ Packet's adapter does not take it. Readers also type a
digit too few or too many: the adapter refuses such a number before asking, and since ZHPHD is
Techlink's own, `techlink-mistyped` names Techlink for it, so the refusal tells the reader to check
the number.

## Links

The search page is the site's tracking page, over plain HTTP as the site serves no HTTPS. It takes
no number in its address, so no link is recorded. The site gives no contact details beyond the
company's name, so no help page is linked.

## Testing

`npm run test:carriers:live -- carriers/techlink`, with `TECHLINK_TRACKING_NUMBER` and optionally
`TECHLINK_UNKNOWN_NUMBER` set outside the repository.
