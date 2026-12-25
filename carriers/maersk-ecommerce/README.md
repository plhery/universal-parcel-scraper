# Maersk eCommerce

Maersk eCommerce is Maersk's parcel business, built on Visible SCM in the United States and B2C
Europe. It sorts parcels for online shops and marketplaces and hands each to a last-mile carrier.
Its numbers are `1M`, the client's seven-character code and ten digits. A parcel SpeedX delivers
carries `1M` before SpeedX's own number instead. The adapter reads Maersk's parcel tracker, and for
B2C Europe's parcels its own tracker, [TrackYourParcel](https://www.trackyourparcel.eu/), which
providers name as the carrier. TrackYourParcel's numbers are `TYP`, the client's three letters, a
letter or digit and eight digits; a shop's link carries the shop's order number instead. Maersk's
freight network is [Pilot Freight Services](../pilot-freight/README.md).

## How it works

1. `direct`: the parcel page at `www.maersk.com/tracking/parcel/{number}` asks `GET
   https://api.maersk.com/ecommerce/tracking/public/packages/{number}` with the consumer key the
   site gives every visitor, and the adapter sends the same request. It needs no cookie, session
   or browser.
2. `retry`: one more read when the first fails to connect or hangs. The first gets half of the
   budget.

- Only a reply whose `maerskTrackingNumber` is the whole number asked is read.
- An unknown number is a 404 with an empty body, read as not found. A 404 with a body, a refused
  key or a redirect is a moved route, and a reply that is not JSON is a schema failure.
- Recognition makes the same lookup.

TrackYourParcel answers a parcel's page to a plain `GET`, in the same two steps:

- A shop's link, `?KC={reference}&AN={code}`, opens the parcel without a postcode. The adapter keeps
  those two parameters and the `HASH` some links carry, which adds the delivery address to the page.
  The page opens without the link's other parameters.
- A `TYP` number needs the delivery country and postcode, which the adapter sends as
  `?country={alpha-3}&orderref={number}&postcode={postcode}`, the address the site's form leads to.
  The site ignores spaces and case, but finds a postcode with a hyphen only as the shop wrote it. A
  Polish or Portuguese postcode is asked as typed, then the other way.
- A wrong code, a wrong postcode and an unknown number get the same kind of answer, read as
  indeterminate and never as not found.
- A page is read only when its order number, its `TYP` number or its last-mile number is the number
  asked.

## Notes

- Maersk relays the last-mile carrier's scans, coded from 77000, after its own. The map stages the
  codes recorded in [statuses.json](statuses.json). A notice recorded there without a stage, such
  as a change to the parcel's data, gets none, so the scan before keeps its stage. A code the map
  does not know is an exception when Maersk flags it as one, else takes the group of the tracker's
  progress rail. The group alone never makes a delivery.
- A scan with an offset, in its own field or behind the clock, is an instant, checked against the reply's UTC clock. Some partners' scans,
  such as DPD's, state none and keep their wall clocks.
- The reply names the last-mile carrier and its number. When the catalog tracks that carrier in the
  destination country and its rule fits the number, they become `delivery_carrier` and
  `delivery_tracking_number`.
- The expected delivery is the day of the tracker's estimate, which names no zone. It is dropped
  once the parcel is delivered.
- TrackYourParcel heads each scan with words of its own and often shows the last-mile carrier's below.
  [statuses.json](statuses.json) stages the headings, and the carrier's words where they say more
  than the heading. An unrecorded heading is read by its words.
- TrackYourParcel's clocks name no zone. Each last-mile carrier's scans keep that carrier's own, so
  all stay wall clocks. After a scan sends the parcel back, the scans that follow are the way back
  to the shop, its delivery to the warehouse included, until "Returned to Customer".
- TrackYourParcel names the last-mile carrier by a logo or by its own name for it, with a link to the
  carrier's page. A link the catalog reads names the carrier, else the few names the adapter knows.
- The destination's town and state become `receiver_address`. The reply names Maersk's client, which
  is the shop, `sender_name`, unless the client ships for shops or the name is an account's code.
  The client's order number and the partner's tracking link are not read, and neither is a scan's
  country, which is the destination's on every scan.

## Limitations

- No signature or proof of delivery, only whether Maersk has one. Maersk's tracker shows no
  recipient's name or weight, and TrackYourParcel no sender.
  TrackYourParcel shows the weight, and the delivery address only through a link with a `HASH`.
- The numbers Maersk gives Cainiao's parcels, `1MCAINIXX` and ten digits, are tracked under
  [AliExpress](../aliexpress/README.md): Cainiao's tracker holds the journey from China as well.
- TrackYourParcel finds a shop's order number as well, but any shop's number can look like it, so
  only a link selects the carrier for one.
- A shop reference with a slash is not read from a link.

## Numbers

Archived parcel pages show numbers of three clients; the samples and their sources are in
[`numbers.json`](numbers.json). The client code varies, so `maersk-ecommerce-1` only offers the
number: recognition asks the tracker, which files the parcel when it knows it. `1M` before a
SpeedX number is Maersk's alone, so `maersk-ecommerce-speedx` selects it, as
`maersk-ecommerce-trackyourparcel` does a `TYP` number. The catalog links a `TYP` number to
TrackYourParcel's form, as Maersk's page does not know it.

## Links

`www.maersk.com/tracking/parcel/` followed by the number opens one parcel. A TrackYourParcel link
does with its `KC` and `AN` codes, or with a reference, country and postcode, and is kept whole
because its codes open the parcel.

## Testing

`npm run test:carriers:live -- carriers/maersk-ecommerce`, with `MAERSK_ECOMMERCE_TRACKING_NUMBER`
and optionally `MAERSK_ECOMMERCE_UNKNOWN_NUMBER` set outside the repository. TrackYourParcel's test
opens the archived link of a sample in `numbers.json`.
