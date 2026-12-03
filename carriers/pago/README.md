# PAGO Logistics

PAGO Logistics (派格国际物流) is a Shenzhen forwarder shipping from China to the United States by air
and sea, with its own warehouses and last mile there. Its site is szpago.com.

## How it works

1. `direct`: one `POST https://www.szpago.com/api/tracking` with `{"number": …}`, as the site's tracking form sends
   it, with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- The reply names the number it answers for; another number is inconclusive. Its state `not_found` with no events is
  the only not found. A found state without events is a parcel without history, and a refused number (HTTP 400
  `invalid_number`) invalid input.
- The form draws each event's time, place and wording, with its `status` in place of an empty wording, and calls the
  parcel delivered when the reply's `shipmentStatus` is `delivered`. The adapter reads the same fields, calls the
  parcel delivered on that status and stages the rows by the shared wording rules otherwise.
- The form shows times as written, without converting them. A time with an offset is an instant; one without keeps
  its wall clock in `local_time`.
- The service limits how often an address asks and answers HTTP 429 beyond that.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the form's script draws. The live check covers
  the route and its not-found answer.
- An event without a time is left out, since it cannot be placed among the others. No delivery estimate, weight or
  delivery carrier.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier: parcels reach it
by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and
`. _ / -` with a digit, as the form does within its wider limit.

## Links

The site opens the number from its `number` parameter.

## Testing

Set `PAGO_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/pago`. The not-found check asks an invented number, or `PAGO_UNKNOWN_NUMBER`
when set.
