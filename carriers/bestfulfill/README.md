# BestFulfill Packet

BestFulfill Packet is the shipping line of BestFulfill, a dropshipping and fulfilment agent in
Guangzhou run by Guangzhou Haoqianyi Trading Co., Ltd. It ships online orders from its warehouses in
China to buyers abroad, where local carriers deliver them. Tracked through the service its
tracking page on bestfulfillpacket.com asks.

## How it works

1. `direct`: two requests, as the tracking page makes them. `GET
   https://www.bestfulfillpacket.com/track?number={number}` is the page, whose data holds a
   `trackToken` for this visit, good for half an hour. `GET /openapi/v1/external/tracking?number={number}`
   sends it as `X-Tracking-Token`. No cookie, account, bot check or browser is needed. The JSON reply
   names the number, the origin and destination countries and the scans, oldest first, its
   partners' included.
2. `retry`: both once more, with a new token, when the site cannot be reached.

- Without its token the service answers HTTP 401 for every number.
- A number the service does not hold gets HTTP 404 with `{"error":"tracking not found"}`, which is
  not found. Another 404, such as the site's 404 page, or a redirect is a moved service.
- The reply must name the number asked.
- Recognition makes the same requests.

## Notes

- Each scan's `time` is an instant with the offset of the place it happened, which is kept.
- Each scan carries a 17TRACK-style sub-status, such as `InTransit_PickedUp`, kept as its
  provider code. The code decides the stage where it is specific, with 17TRACK's safeguards:
  generic transit yields to the wording, a delivery code needs a delivery's wording, and a customs
  code yields to wording that says customs is done. BestFulfill files the last mile's whole leg
  under `OutForDelivery_Other`, from the hand-off to the delivery carrier on, so a scan there worded
  as an arrival, a departure or the partner's collection is in transit. The rows seen are in
  [`statuses.json`](statuses.json). 4PX's sentences come word for word, so one not listed there is read as
  [4PX's map](../four-px/statuses.json) reads it.
- The customs agent's receipt after the import release is in transit, as at [4PX](../four-px/README.md).
- The feed can turn a whole parcel to Chinese, the scans it gave in English before included. The
  Chinese it is known for is shown in the feed's own English for the same scan.
- 4PX hands a parcel that did not go abroad back to its client, the sender, under the sub-status
  `Returned`. The courier in China that carries it there then adds its scans without a sub-status,
  its collection and its delivery included: they read as the return, not as a delivery to the
  recipient. A later scan with a sub-status, or one the map lists, sends the parcel out again.
- Some scans of a parcel between carriers have no wording, only a time and a generic sub-status;
  they are left out.
- A United States place's trailing ZIP code is a part of its own in the location: `TOWN, ST, 00000`.
- A partner writes its site in China, `HZ`, with the parcel's destination country after it, before the flight: only the
  site is kept. The line's own name in the place of its warehouse is no place.
- The last-mile carrier's number comes from the reply's `localNumber`, or else from the scan
  `Last Mile Tracking Number: …`, and is kept as the delivery number, including when the reply has no scans. The reply's summary status is
  not read; the scans decide.
- While the parcel is out for delivery, a relayed USPS round, `Out for Delivery, Expected Delivery
  Between 11:15am and 1:15pm`, is the estimate: the slot on the scan's day at the offset it states,
  or the day alone for a round due `by` a time. A later scan that moves the parcel on ends it.
- The delivery's scan gives `delivered_at`, and the spot where its wording says the parcel was left is
  the `delivery_note`.
- The courier J&T Express Mexico's round names, with their phone, is `courier_name` and
  `courier_phone`. A site's code in the name's place names nobody.

## Limitations

- No estimate before the delivery round, and no weight, service or recipient.

## Numbers

Tracking numbers are BEST and fourteen digits. The tracker answers every public sample, so the rule is high
confidence. The samples and their sources are in [`numbers.json`](numbers.json).

## Links

Tracking links carry one or more numbers, one per line, as `number` on the tracking page.

## Testing

`npm run test:carriers:live -- carriers/bestfulfill`, with `BESTFULFILL_TRACKING_NUMBER` and
optionally `BESTFULFILL_UNKNOWN_NUMBER` set outside the repository.
