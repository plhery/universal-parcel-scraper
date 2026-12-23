# Bob Go

Bob Go is a South African shipping platform: online shops book their parcels with a choice of
local couriers through it, and their buyers follow them on Bob Go's tracker under Bob Go's own
reference. Tracked through the service behind that tracker.

## How it works

1. `direct`: `GET https://api.bobgo.co.za/tracking?tracking_reference={reference}`, the request
   track.bobgo.co.za makes. No account, key, session or browser is needed.
2. `retry`: when Bob Go cannot be reached or hangs, the service is asked again once. The first
   try gets half of the budget.

- The answer lists shipments, each with its state, merchant, courier, service and checkpoints.
  Only the shipment filed under the whole reference asked is read.
- A reference Bob Go does not hold gets HTTP 404, or HTTP 500 as it once did, with a message
  naming it, read as not found. Any other 500 stays an upstream error. A 403 or a bot check is a
  challenge; a redirect is a changed service; any other 404, or a 410, means it moved.
- Recognition makes the same request.

## Notes

- Bob Go files every courier report under one of its own states, which the map reads as the
  event's code. The event keeps the state's label and the courier's message, as the tracker
  shows them. The shipment's own state sets the current stage when the map knows it.
- Checkpoint clocks carry their offset.
- The checkpoint's location is the courier's hub code, such as a two-letter courier prefix
  before a city code, and is not read: it would read as a place in another country.
- The merchant is the sender and the service level the service. The courier is not kept as a
  delivery partner: the reply gives no number of the courier's own.
- Who took the parcel is `signed_by` where the courier's delivery report names them ("received by …").
- A pickup or delivery PIN, which the tracker shows for some parcels, is never read.

## Limitations

- The delivery estimate is read by its days on South Africa's clock, up to the last day of its
  window (`shipment_estimated_delivery_date_to`). The window opens when the service level starts
  counting, as early as the booking, so the earliest delivery day opens it later where Bob Go
  gives one. A filled estimate in another layout is named in `unread_estimates`.

## Numbers

The one public reference is `UA` and six capitals or digits. No rule claims it, so recognition
never asks Bob Go for it and a lookup reaches it when the carrier is chosen. References that
open with `BOB`, a letter and six or seven capitals or digits are Bob Go's as well: readers
tracked them as RAM's or Fastway's parcels, and Bob Go's tracker answered each one asked,
among them one Fastway's own tracker did not know. `bob-go-2` names Bob Go for `BOBF` and seven
capitals or digits, the references of parcels Fastway carries, which a check filed under Fastway
would otherwise never ask Bob Go about. `bob-go-1` offers Bob Go for the others with low
confidence, so recognition asks its tracker: RAM's tracker answers its `BOBR` references too.
The adapter takes six to thirty capitals or digits.

## Links

`track.bobgo.co.za/{reference}` opens the tracker on one reference. A reference Bob Go does not
hold sends it back to its empty home page, so the daily link check cannot verify the link.

## Testing

`npm run test:carriers:live -- carriers/bob-go`, with `BOB_GO_TRACKING_NUMBER` and optionally
`BOB_GO_UNKNOWN_NUMBER` set outside the repository.
