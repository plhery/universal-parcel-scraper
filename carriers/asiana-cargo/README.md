# Asiana Cargo

Asiana Airlines, South Korea's second airline, carries freight in the holds of its passenger flights. The adapter
tracks its air waybills through the waybill trace on its cargo site, asianacargo.com.

## How it works

1. `direct`: `POST /tracking/searchTraceAirWaybillResult.do` with the form's `prefix` and `awbNumber`, as the trace
   page's script sends them, with no session, cookie or token. The JSON reply holds an item per waybill the airline
   holds, with its summary, bookings and history. A read that fails to reach the site, or hangs, is sent once more.

## Notes

- AirZeta runs the same portal on its own host and records, so both adapters share
  [tracePortal.ts](tracePortal.ts).
- History rows carry a Cargo-IMP event code, the station, a message and a UTC clock, read as the page's hidden UTC
  column reads it. The station's own clock is not read: the page shows only its first ten characters, and no reply
  shows its format. The stages follow the codes the page's milestone diagram draws, as
  [statuses.json](statuses.json) says.
- A notice, documents handed over or a delivery away from the waybill's destination is a step on the way. A
  waybill delivered in parts is delivered once its delivered pieces reach its total; until then its latest other
  stage leads.
- A waybill the airline does not hold comes back without an item, read as not found. One it lists without a history
  row, as it lists some without a booking, is known without history.
- The consignee a history row names is the recipient. The shipper, the goods, the booked flights and the weights,
  which carry no unit, are not read.

## Limitations

- The reply's found layout comes from the page's script; no public waybill with a history is known, so the found
  fixture is synthetic.
- The trace takes the number only from its form, so no address opens one shipment.

## Numbers

An Asiana Cargo air waybill is the prefix 988 and an eight-digit serial whose last digit is the first seven modulo
7. Detection has no rule, since every airline's waybills share the format. Why there is no public sample is in
[`numbers.json`](numbers.json).

## Testing

`npm run test:carriers:live -- carriers/asiana-cargo`

The live test reads the example waybill explainer pages give, which Asiana lists without events.
`ASIANA_CARGO_TRACKING_NUMBER` tracks a waybill with a history, and `ASIANA_CARGO_UNKNOWN_NUMBER` checks the
not-found answer.
