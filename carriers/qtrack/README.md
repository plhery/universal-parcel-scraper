# QTrack

QTrack is AutoDS's tracking service for dropshipped orders: a store's order gets a QTrack number,
and qtrack.io shows the history of the parcel behind it. The adapter reads the reply QTrack's
tracking page asks.

## How it works

1. `direct`: `POST api.qtrack.io/api/tracking/details/{number}` with an empty JSON body and the
   page's origin, without a key or session. A shipment's reply names its `tracking_number`, a
   `status` code and its `shipping_table`: each event a `date` with its offset, a `message`, a
   `location` and an `event_status` code. A number QTrack does not hold gets HTTP 400 with error
   type `TrackingNotFound`, the type the page reads as not found; another HTTP 400 is a failed
   request.
2. `retry`: the same read once more after a request fails to reach the API or hangs. The first
   attempt gets half of the budget.

## Notes

- The reply's `tracking_number` must be the number asked; another number is left open.
- Status codes come spelled with and without spaces ("In Transit", "InTransit"), and are staged
  alike from [statuses.json](statuses.json). The shipment's own code gives the current stage; an
  event's code stages that event. A code QTrack has not shown is kept without a stage.
- Times keep the offset the API states. Aggregators that list QTrack show these scans an hour
  apart from the API's instants.
- An event's place is a state's code and a postcode, from the first event on, before anybody has scanned the parcel. Nothing
  tells whether it is the recipient's, so the shared check for private details finds it and only the parcel's owner reads it.
  "BE" before five digits is Berlin, since Belgium's postcodes have four, and stands as that town alone, without the postcode.
- A shipment without events is known, with its status alone.

## Limitations

- The found reply's fields rest on the page's script and on a reply seen for a live shipment; no
  public number is known, so the delivered fixture is synthetic in that shape.
- The carrier carrying the parcel is not named in the reply.
- No expected delivery, weight or proof of delivery.

## Numbers

The page takes letters, digits and hyphens. No public number is known, so detection names no
QTrack layout.

## Links

`qtrack.io/home/{number}` opens one number; a number QTrack does not hold goes to its not-found
page.

## Testing

Set `QTRACK_TRACKING_NUMBER` and optionally `QTRACK_UNKNOWN_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/qtrack`.
