# Faster Express & Cargo

Faster Express is a Dubai forwarder moving Chinese shippers' goods to the Gulf states, with customs
clearance, warehousing and delivery. Its site is faster.ae.

## How it works

1. `direct`: one `GET https://faster.ae/api/portal/track?trackingNumber={number}`, as the site's tracking page sends
   it, in English, with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- A number the service does not hold is answered with code 404 and a message that no track was found: only that is
  not found. Another code, or a list without the number asked, is inconclusive.
- The service lists each number it holds under that number, and the adapter reads only the entry for the number asked.
  Its rows are staged by the shared wording rules; the page names no status code.
- Each row carries its place, which the page does not draw. The adapter keeps it.
- Rows give no zone and are written in China and in the Gulf: each keeps its wall clock in `local_time`.
- The operations portal on op.faster.ae asks another service, `api/service/status-logs/listWithBooking`, which answers
  an unknown number with an empty list. The adapter reads the tracking page's service.

## Limitations

- No public number of a parcel is known. The found fixture is the answer for the sample the tracking page offers, which
  the service fills with demo rows.
- The route, the service's name and the order number are not read. No delivery estimate, weight or delivery carrier.

## Numbers

No public page shows a Faster Express number, so there is no rule and detection never offers the carrier: parcels reach
it by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

The tracking page opens numbers from its `no` parameter and draws the reply the adapter reads; the operations portal
opens them from its `ids` parameter.

## Testing

Run `npm run test:carriers:live -- carriers/faster-ae`. The found check asks the tracking page's sample, or
`FASTER_AE_TRACKING_NUMBER` when set outside the repository; the not-found check asks an invented number, or
`FASTER_AE_UNKNOWN_NUMBER` when set.
