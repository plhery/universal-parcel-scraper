# Hercules Freight

Tracks Hercules Freight (Hercules Forwarding, Inc.), a less-than-truckload carrier between the
United States and Canada, by PRO on its own Track Shipment page.

## Retrieval

The `direct` step GETs `herculesfreight.com/Forms/TrackShipment`, which opens a `ci_session`
cookie, then posts the form to the same page in that session: `TrackerType` "Pro Number",
`TrackerValue` and `btn_submit`, as `multipart/form-data`. There is no token, captcha or sign-in.
Opening the page with the fields in its address runs no lookup.

The adapter writes the multipart body out with a fixed boundary rather than building a
`FormData`: a browser build cannot import undici, and a `FormData` from one fetch
implementation is not encoded by another, so any `fetcher` sends the written body as it is.

- The result's "PRO Number" heading must name the whole PRO asked; another one is
  indeterminate.
- Only "Invalid PRO# number" naming the PRO asked is not found. The form's own notice for a
  value that is not eight digits is invalid input, and the form returned with an empty result
  is indeterminate.
- A PRO with no status, progress step or milestone is no history, with the reason `listed`.
- Recognition makes the same requests. Failures drop the request details, which hold the
  session cookie.

## Scans and clocks

The result shows a five-step progress strip, the status, the delivery date and time and who
received the shipment, a customs history, the terminal system's shipping history and delivery
images. Guests see the shipping history's tab hidden, but the page carries it. Its notes are
the terminal system's own: pickups, line-haul loading and arrival, holds, appointments, local
delivery routes and delivery, among customer, driver, EDI and bookkeeping entries.

The adapter keeps the milestones it knows, in shortened words that leave out the route,
driver, manifest, trailer and status-change fields ([`parser.ts`](parser.ts)), and who
received the shipment. It does not read the other notes, which name customers and drivers, the
customs history or the images. The history labels its clocks Central time, read as `America/Chicago`; the
delivery date and time use the same clock.

The strip's newest done step, or the status, settles a delivery; otherwise the newest staged
milestone leads ([`status.ts`](status.ts)). A delivery appointment and the hold that waits for
it keep the stage before them. Before the delivery, the newest appointment's day is the
estimate.

## Network access

Sucuri refuses the tracking post from Europe with HTTP 403 and its "Access from your Country
was disabled" page, which the adapter reports as a challenge, while the form's page loads.
Consumers outside the United States and Canada supply a `fetcher` routed through a North
American network; proxy credentials stay with the consumer.

## Numbers

PROs are eight digits, which the tracker takes with an optional dash. Bare eight-digit runs
are other carriers' numbers too, so no rule claims them and a gap declaration covers the
layout. The tracker also searches by bill of lading, purchase order and pickup number, which
the adapter does not ask. The samples and their sources are in [`numbers.json`](numbers.json).

## Links

The Track Shipment form posts the number, so no address is used as a template. Older PRO
details pages at `herculesfreight.com/users/viewPRODetails/{number}` and
`herculesfreight.com/forms/viewprodetails/{number}` carry the number in the path.

## Testing

Set `HERCULES_FREIGHT_TRACKING_NUMBER`, optionally `HERCULES_FREIGHT_UNKNOWN_NUMBER`, and
`HERCULES_FREIGHT_PROXY_URL` outside Git, then run:

```sh
npm run test:carriers:live -- carriers/hercules-freight
```
