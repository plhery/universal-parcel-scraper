# Ward Transport & Logistics

Tracks Ward's less-than-truckload freight in the eastern United States by PRO, on the
shipment page of Ward's own tracker.

## Retrieval

One `direct` GET asks `wardtlctools.com/wardtrucking/traceshipment/create` with the PRO in
`pro`. The tracker answers with its server-rendered "Your Shipments" page, with no token, captcha
or sign-in.

- The page's "Pro Numbers" heading must name the whole PRO asked; another one is indeterminate.
- Only the status line "Pro is not in Ward system" is not found. A page without the tracking,
  a block page and a failed request keep their failure kinds.
- A PRO listed without a status or movements is no history, with the reason `listed`.
- A status line the adapter cannot stage, without movements, is indeterminate: it could be a
  notice rather than the shipment's status.
- Recognition makes the same request.

## Scans and clocks

The page shows the status line, the shipper's and consignee's names and addresses, the pickup,
due and delivery days, a delivery appointment, pieces, handling units, the weight in pounds, the
BOL and PO numbers, requested services and the movements, newest first. Each movement has a
date and a 12-hour time with no zone, a place and a wording. The adapter keeps the clocks as
wall clocks and reads the place as given, a town with its state and ZIP code or, for a service
center, its town.

The status line settles a delivery; otherwise the newest movement with a stage leads
([`status.ts`](status.ts)). A delivery appointment, set or moved, keeps the stage before it.
Before the delivery, the estimate is the day of a new delivery appointment, which its movement
names, with the appointment's hours the page shows, else the due day. A later change of the
appointment names no day and brings the due day back. The "Received by" movement gives who signed
and is no scan of its own.
The shipper's address and the references are not read.

## Network access

`wardtlctools.com` only answers connections from the mainland United States and Canada; from
Europe and elsewhere the connection times out before any reply. Consumers elsewhere supply a
`fetcher` routed through a North American network; proxy credentials stay with the consumer.
Ward publishes no tracking app.

## Numbers

Ward prints PRO numbers as a three-digit terminal, a dash and seven digits. The tracker also
takes the ten digits without the dash, and eleven digits with a zero after the terminal, which
it shows in the printed form; the adapter accepts the three. Both shapes are shared with other
carriers, so no rule claims them. The tracker also searches by bill of lading with the origin
postal code, which is not a tracking number. The samples and their sources are in
[`numbers.json`](numbers.json).

## Links

Ward's tracker reads a PRO number from `?pro=` on
`wardtlctools.com/wardtrucking/traceshipment/create`.

## Testing

Set `WARD_TRUCKING_TRACKING_NUMBER`, optionally `WARD_TRUCKING_UNKNOWN_NUMBER`, and
`WARD_TRUCKING_PROXY_URL` outside Git, then run:

```sh
npm run test:carriers:live -- carriers/ward-trucking
```
