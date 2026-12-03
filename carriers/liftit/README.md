# Liftit

Liftit parcels are tracked on its own tracker.

Liftit is a delivery company from Bogotá whose own drivers carry first-, middle- and last-mile loads
for shops and manufacturers.

## Numbers

Its tracker takes task codes and order codes, starting with T and O, which its search box calls
tracking codes. The archived task codes are a T, hexadecimal digits and an L. No rule offers Liftit.

## How it works

The tracking page asks `api.liftit.co/v1/show_task?uuid=<code>` for a task code and
`api.liftit.co/v1/show_order/<code>` for an order code, without a session or CAPTCHA. The adapter asks
the same way, upper case and without spaces, and any other code as a task's, as the page does. A lookup
that fails to reach the tracker or hangs gets one more try.

- `status` "zero_results" from the task route, or HTTP 422 with error 2034 from the order route, is a
  code the tracker does not hold: not found.
- An order without a task yet, or a task without any step time, has no history yet.
- A task for another code, another status or another HTTP 422 is inconclusive. HTTP 429 is a rate
  limit, and another HTTP answer an unavailable tracker.

## Notes

- The reply has no scans, only the times of the task's steps. The adapter lists them as the page shows
  them: in the warehouse, driver assigned, on the way, at the address, then delivered, returned or
  rescheduled. The task's status code sets the parcel's stage.
- The page reads status 101 as 6, a return, and dates the return at the time the task ended. A
  rescheduling is dated by the task's last update, which the page shows only then.
- The page reads a time without an offset as UTC.
- The estimate is read while the task is open.
- The driver, vehicle, live position, drop-off point, signature, recipient's name, delivery photos and
  shop are not read.
- The found replies are the public samples' own, trimmed of those fields.

## Links

`tracking.liftit.co/<number>` opens one shipment, and the library reads the number from that
address. Addresses that hold an internal id with dashes are left alone.

## Testing

Set `LIFTIT_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/liftit`. The not-found checks ask invented task and order
codes, or `LIFTIT_UNKNOWN_NUMBER` for the task when set.
