# CJ Packet

CJ Packet is the shipping line of CJ Dropshipping. Parcels leave CJ's warehouses in China with a
forwarder such as Cainiao or Yanwen and are handed to a courier in the destination country,
which often prints its own number. LuWei Express, CJ's line from Yiwu, runs on the same tracker.
Tracked through the lookup its tracking page makes.

## How it works

1. `direct`: one `POST https://www.cjpacket.com/cj-logistics-api/refactoring/cjpacket/track`
   with the body `["{number}"]`, as the tracking page's script sends the numbers in its address.
   It needs no cookie, token, key or browser. The JSON reply has one entry per shipment found,
   with its service, countries, summary status, the forwarder's and the courier's numbers, the
   courier's name and the scans, newest first.
2. `retry`: one more try when the request fails to reach the site or hangs. The first try gets
   half of the budget.

- The tracker reads a number in lower case as unknown, so the number is sent in capitals.
- An unknown number is HTTP 200 with an empty list, which the page reports as "No tracking info
  found.". A 404 or a redirect is a moved route.
- `success: false` is inconclusive; the service gives it for a request it cannot read.
- The tracker also finds a shipment by its forwarder's or its courier's number, so a shipment
  counts only when its own `cjTrackNumber` is the number asked.
- Cloudflare sits in front of the site. Its browser check in place of the reply is a challenge.
- Recognition makes the same request.

## Notes

- Each scan's `eventTime` is the scanning site's wall clock. The forwarder's and the courier's
  scans usually also carry `eventTimestamp`, the same moment in epoch milliseconds, which the
  page shows in the viewer's zone. Their difference is the site's offset, so those scans are
  returned at it. Some forwarders' scans have no timestamp and keep their wall clocks. CJ's own
  label line has none either: its digits are UTC's, eight hours behind the forwarder's receipt of
  the same order's data, and it is returned on UTC.
- The page lists scans by wall clock, so a scan at a European offset can sit below a Chinese one
  it followed. The reply's order stands.
- Scans carry wording only, CJ's own and the forwarder's and courier's as they word them, in
  English or the destination's language. The wordings in [statuses.json](statuses.json) stage
  them, with the station that opens a Chinese express network's rows in 【】 read as an ellipsis;
  the shared wording rules stage the rest. The shipment's `status`, one of the tracker's eight tabs, decides the stage; while it is
  one of the tabs before the last mile, the newest scan says which of those legs the parcel is
  on, such as customs at the destination. A delivery's time is its delivered scan's when that
  scan has an offset.
- The tracker can list a last-mile scan twice, at its town and at the town's state alone. The
  town's is kept.
- The courier's lines can open with their place in brackets, which stands in for a missing
  location. A line keeps the courier's support contact and any phone number it gives, which its
  stage is read without; e-mail addresses are taken out. A delivery keeps the person who signed for it, who is
  the delivered parcel's `signed_by` unless it has moved on since.
- The courier's number comes from the reply's last-mile field, which the page labels "Last Mile
  Delivery Tracking Number". The courier is handed over when the reply names one the catalog
  knows and its rules fit that number. A USPS routing barcode gives its package identifier.
  While the field reads "Updating", the sixteen digits that JiaYou's row "New tracking number
  assigned" gives stand in for it. That row names no courier.
- CJ sends for the shops that sell its goods, and the reply names the shop: it is the sender.
- The order's numbers, the forwarder's number, the origin country and the courier company's own
  phone field are not kept.

## Limitations

- No delivery estimate, weight, or recipient's name or address. The page's day count is
  the time in transit, not an estimate.
- Older parcels drop out of the tracker, which then answers as for an unknown number.

## Numbers

CJ Packet numbers start `CJP`, then two or three letters, ten digits and `YQ`. Customers quote
them in reviews of the service, and archived lookups on CJ Packet's tracker show both forms.
LuWei Express numbers have the same layout after `LWP`; its tracker on `lw.comeorders.com` asks
the same backend, which answers them on CJ Packet's lookup with LuWei's service name.
`cj-packet-1` claims both layouts with high confidence: many forwarders end their numbers in `YQ`,
each behind its own prefix, and no other carrier's numbers start `CJP` or `LWP`. The tracker also answers the forwarder's number, such as Yanwen's, and the
courier's; those stay with their carriers. The samples and their sources are in
[`numbers.json`](numbers.json).

## Links

The tracking page at `cjpacket.com` puts the numbers it shows in `trackingNumber`, separated by
commas, and reads them back from there, so `www.cjpacket.com/?trackingNumber={number}` opens
one parcel.

## Testing

`npm run test:carriers:live -- carriers/cj-packet`, with `CJ_PACKET_TRACKING_NUMBER` and
optionally `CJ_PACKET_UNKNOWN_NUMBER` set outside the repository.
