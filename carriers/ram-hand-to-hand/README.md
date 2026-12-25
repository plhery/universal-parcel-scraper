# RAM Hand-to-Hand Couriers

RAM is a South African courier for high-value and secure deliveries. International shipments
travel on DHL Express waybills, which belong to DHL. Tracked through the lookup its tracking page
makes.

## How it works

1. `direct`: one `GET https://www.ram.co.za/api/track/{number}`, as the tracking page at
   `ram.co.za/track/{number}` makes it once it has loaded. It needs no cookie, token, key or
   browser. The JSON reply has the waybill, the sender's reference and the scans grouped under
   their day, oldest first.

- An unknown number is HTTP 200 with a single `NO TRACKING FOUND` line, which the page reports
  as not found. The line carries the lookup's own day and time, or none for a short number. A
  404 or a redirect is a moved route.
- The reply must echo the number asked. The lookup gives it back in capitals.
- Recognition makes the same request.

## Notes

- A scan's time is a wall clock to the minute under its day's heading, such as `23 March 2022`.
  The reply names no zone, so clocks stay `local_time`.
- The tracker writes each scan as one line, such as `OUT FOR DELIVERY IN Isando, Johannesburg`.
  The place after `IN` becomes the location and the wording keeps `OUT FOR DELIVERY`, so the
  wording does not change with the branch. A road leg names both ends: the end where the scan
  happened becomes the location and the other stays in the wording. `Client Site`, RAM's word
  for the sender's premises, and `Bob Go`, a platform shops book RAM through, name no place and are no
  location.
- The page shows a run of the same line on one day once, at its last time: one line per parcel
  of the waybill. The adapter does the same.
- A line keeps what follows its place: a failed delivery's reason, a call's subject, the notes
  call-centre staff type after it, with RAM's # over digits, and `RECEIVED BY` with the receiver's
  name, which is `signed_by` too. The stage is read from the wording and its first detail alone.
  The sender's reference is not kept.
- Text, e-mail and call records move nothing. The proof of delivery filed hours after a delivery
  (`POD CAPTURED`, `POD RETURNED`) is office work and is left out.
- A parcel going back is closed under its waybill, `RETURN TO SENDER ON` another one, and the lines
  after it end in `(Returned on …)`: they are the way back, whose `DELIVERED` is the parcel returned
  and whose receiver is no signatory. The return's own waybill is not kept.
- A collection's lines name the sender, who is the `sender_name` and whose premises are left out, and
  the courier who collects, so the map reads them by their opening words: the request and the courier's assignment are registered, the courier's app recording the
  collection is the acceptance, and a collection the courier could not make is no delivery attempt.
  `CONSIGNED` is the acceptance too, unless a collection was asked for: the parcel then waits at
  the sender's.
- The page's two-part path, `/track/{account}/{reference}`, first turns a sender's reference into
  a waybill through `/api/track/resolve/`. The adapter reads the waybill alone.

## Limitations

- No service, weight, delivery estimate or delivery time as an instant.
- No reply read names a DHL Express waybill, so there is no hand-off.
- The Advanced Online Tracking the page offers account holders needs a login and is not read.

## Numbers

Waybills are `RAM` followed by eight digits. Shorter references of one or a few letters followed
by six or seven digits also have histories on the tracker. Rule `ram-hand-to-hand-1` suggests RAM
for the `RAM` waybills at low confidence, since none of them has been seen with a history, and
recognition asks the tracker about them. A letter followed by seven digits is also a GLS layout,
and the other references are too generic to point to RAM, so no rule claims them.

The adapter takes six to thirty letters and digits, at least one a digit: the lookup answers for
anything, and cuts the number it echoes to thirty characters. The samples and their sources are
in [`numbers.json`](numbers.json).

## Links

RAM's tracker reads the number from the path, as in `ram.co.za/track/<number>`; older addresses
use `/Track/`.

## Testing

`npm run test:carriers:live -- carriers/ram-hand-to-hand`, with
`RAM_HAND_TO_HAND_TRACKING_NUMBER` and optionally `RAM_HAND_TO_HAND_UNKNOWN_NUMBER` set outside
the repository.
