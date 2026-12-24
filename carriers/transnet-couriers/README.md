# Transnet Couriers

Transnet Couriers consignments are tracked on its own tracker.

Transnet Couriers Ltd, of Leeds, runs same-day, overnight, European and worldwide express
courier services.

## Numbers

Its tracker takes an air waybill number. No public page shows one, so there is no rule.

## How it works

Its tracker is its account on courier-bookings.com, courier software that gives each courier a
numbered subdomain. The tracking box is on the TRACKING page of its own site. The adapter opens
`30584626.courier-bookings.com/trackit.aspx?AWB=<number>`, as a tracking link does, without a
session or CAPTCHA, and reads the page's labelled fields: the day the consignment was booked, the
proof of delivery's date and time, and the delivery agent and its waybill. A lookup that fails to
reach the tracker or hangs gets one more try.

- The page with the number and every other field blank is a number the tracker does not hold: not
  found. It shows no wording.
- A consignment with details but neither a booking day nor a proof of delivery has no history yet.
- A page for another number, or with an error message, is inconclusive. HTTP 429 is a rate limit,
  and another HTTP answer an unavailable tracker.

## Notes

- The booking stages as registered and the proof of delivery as delivered; the page has no other
  status. The delivery agent's waybill is kept when the agent is a carrier the catalog tracks and
  the waybill is one of its numbers.
- The page's dates and times have no zone, so they are kept as wall clocks.
- The address keeps the page's lines, the recipient's name among them when it is there. The special
  instructions are the delivery note. The weight has no unit, so it is not read, and neither are the
  pieces, references and contents.
- No public number is known, so the found page is synthetic, the not-found page with its labelled
  fields filled in, and no rule offers Transnet Couriers.

## Links

`30584626.courier-bookings.com/trackit.aspx?AWB=<number>` opens one consignment, and the
library reads the number from `AWB`. Other couriers' subdomains have no rule.

## Testing

Set `TRANSNET_COURIERS_TRACKING_NUMBER` outside the repository for a known consignment and run
`npm run test:carriers:live -- carriers/transnet-couriers`. The not-found check asks an invented
number, or `TRANSNET_COURIERS_UNKNOWN_NUMBER` when set.
