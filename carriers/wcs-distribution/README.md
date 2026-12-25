# WCS Distribution

Tracks WCS Distribution's shipments by PRO number.

WCS Distribution distributes food, beverage, confectionery and retail products with its own
multi-temperature fleet, running LTL, truckload and pool distribution from Livermore, California and
Goodyear, Arizona. Its site is wcsdistribution.com.

## How it works

1. `direct`: one `GET http://www.wcsdistribution.com/cgi-bin/wbprotrk?wbfb={pro}&wbscac=&idbutton=Trace`, as the trace's form sends
   it. It needs no cookie, key, CAPTCHA or browser. The host answers
   plain HTTP only.
2. `retry`: one more try after a lookup that fails to connect or hangs. The first try gets half
   of the budget.

- The trace is `wbprotrk`, the PRO trace of the TGIF freight system, read by
  [wbprotrk.ts](../numark-transportation/wbprotrk.ts), which [NuMark Transportation](../numark-transportation/README.md)
  also uses.
- A PRO number without a bill is HTTP 200 with "Error: Bill not found" and the number back in the
  form. "Invalid Pro number" refuses a number shorter than five or longer than nine digits; the
  adapter sends only five to nine digits.
- The adapter keeps an answer only when its `Pro:` heading is the number asked.

## Notes

- No WCS Distribution shipment has been seen. The trace answers an unknown number with the platform's
  absence message, which the shared reader reads unchanged; a found bill is read in the layout
  NuMark's and JTS Express's traces give. Its own status wordings have not been seen, so no row
  gets a stage and the status stays unknown.
- Rows keep wall clocks in `local_time`: the page names no zone.
- Who signed for a delivery is kept, and of the parties the consignee's name, town, state and ZIP
  code and the shipper's name; manifest numbers and references are not.
- The site links only the customer login of the same system; the trace answers on the same host without one.

## Limitations

- No estimate, weight, service or proof of delivery.
- Five to nine digits are shared by many carriers, so no rule claims them and preflight does not
  ask WCS Distribution. A PRO number reaches the adapter when it is filed under the carrier or opened
  from a link to the trace.

## Links

The search link is the PRO trace on www.wcsdistribution.com, and the help link its contact page, over
plain HTTP as the site serves no HTTPS.

## Testing

Set `WCS_DISTRIBUTION_TRACKING_NUMBER` (and `WCS_DISTRIBUTION_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/wcs-distribution`.
