# Liccardi Express Courier

F.lli Liccardi is a courier from the Naples area with branches across Italy. Tracked through the
lookup its tracking page makes, and through that page in the browser service when the lookup is
refused.

## How it works

1. `direct`: one `GET https://operativo.liccarditrasporti.com/ope/rest/tracking/{number}`, the
   lookup the tracking page on `my.liccarditrasporti.com` makes for the number in its address.
   It needs no cookie, token or key, and the service refuses a request that does not name the
   tracking page as its `Referer`, so the adapter sends it. The JSON reply has the shipment's
   summary, its parcels with their scans and its planned delivery day. The lookup's host can
   refuse plain HTTP clients with a 403, which is a challenge.
2. `retry`: a lookup that fails to reach the service, or hangs, is sent once more within the
   budget. The first try gets half of the budget; with a browser service each gets at most ten
   seconds.
3. `trawl`: after a check or a refusal, the browser service opens
   `my.liccarditrasporti.com/segui?ldv={number}` in a fresh context. SafeLine's check passes in
   the page, which reloads and makes its own lookup. The [helper](../../trawl/liccardi-browser.mjs)
   listens before navigating, keeps the first reply to a lookup of the whole number, and keeps
   only the fields the parser reads. `LICCARDI_BROWSER_PROXY_URL`, an HTTP(S) proxy origin,
   opens that whole context on the proxy: SafeLine refuses the service's datacenter address and
   lets an Italian residential one through. After a refusal the direct steps rest and lookups go
   straight to the browser step.

- An unknown number is HTTP 404 with the message `Shipment not found`. Any other 404, a 410 or
  a redirect is a moved route.
- The tracking page sits behind SafeLine, a firewall whose browser check (HTTP 468) a plain
  HTTP client cannot pass. Its check, a 403 or any other refusal is a challenge, from either
  host.
- The service finds a shipment by its own seven or eight digits (`ldv`) or by its label's
  thirteen (`courierLdv`). The reply must give back the whole number asked; one for a number
  that only starts the same is inconclusive.
- Recognition asks the same lookup. The service answers an unknown number with its own 404, so
  a shipment it returns is known even before its parcels' first scan. Where the lookup is refused,
  browser recognition opens the tracking page as the `trawl` step does: a label's thirteen digits
  name no carrier by themselves, so a refused lookup alone would leave its reader without one.

## Notes

- Scan times are UTC instants, which the page shows in the visitor's zone. They are returned at
  Italy's offset. The pickup events in the same reply carry Italy's offset and agree with them.
- Each parcel of a shipment has its own scans, which mostly repeat the others' a second or two
  apart. The history keeps a scan once per branch and code within a minute. The shipment is
  delivered when every parcel is; until then it takes the newest scan of a parcel still on its
  way.
- The `codEsito` stages a scan. The map covers the tracker's own list of event codes
  (`/ope/rest/codiciEsiti`) and follows the page's script, which files them under five progress
  steps, apart from the steps that hide a pickup point, a return or a failed delivery: the page
  counts a locker as delivered and a return to the sender as in delivery. Reasons the driver
  gives for not delivering that day, such as a closed shop, bad weather or a broken-down van,
  are failed attempts. Codes that move nothing or do not say which way the parcel went have no
  stage.
- The estimate is the delivery day the page shows over the history when the reply has one, else
  the planned day as last updated, else the first planned. A shipment delivered, returned or on
  its way back has none. A filled `estimatedArrivalTimeStart` or `estimatedArrivalTimeFinish`, a
  slot on that day which the adapter does not read yet, is named in `unread_estimates`.
- When the reply names another courier and its waybill, which the page shows as that courier's
  lettera di vettura, the waybill becomes the delivery number. The reply's courier codes are
  not known, so the number's own detection decides whether another carrier is asked.
- A driver's note on a scan, such as who signed or the neighbour told, follows the scan's words in
  brackets; a scan without a stage keeps it in `original_description`. A delivery's note that
  starts with "Firmato" gives `signed_by`, and one that starts with "Lasciato" `delivery_note`.
- The driver the newest scan names is `courier_name`, and the shipment's `rsm` the `sender_name`.
- The recipient's postcode, town and province, with the name and street when the reply fills
  them, are returned as `receiver_name` and `receiver_address`.
- The drivers' positions, the sender's references, the proof of delivery, the shipment's
  internal progress codes and the pickup the parcel came in, which lists every parcel of that
  pickup, are not kept.

## Limitations

- No weight or service name.

## Numbers

Liccardi's help page says its tracking number is seven digits or starts with `66`. Shipment
numbers have since reached eight digits. A label's thirteen digits are `660`, the shipment number
on eight digits and two more. Complaints and reviews quote both. Five carriers already match
thirteen digits, so a low rule offers Liccardi for a label's thirteen digits starting `660`
among them, and recognition asks it first. Seven and eight digits are shared by many more, so
detection leaves the shipment numbers unclaimed. The adapter asks only for those three shapes. The samples and their
sources are in [`numbers.json`](numbers.json).

## Links

The tracker on `my.liccarditrasporti.com/segui` reads the number from `?ldv=` and searches
for it when the page opens, so `my.liccarditrasporti.com/segui?ldv={number}` opens one
shipment. The library reads the number from that address.

## Testing

`npm run test:carriers:live -- carriers/liccardi`, with `LICCARDI_TRACKING_NUMBER` and
optionally `LICCARDI_UNKNOWN_NUMBER` set outside the repository. The browser step needs the
browser service, and from a datacenter address `LICCARDI_BROWSER_PROXY_URL`.
