# Zajel

Zajel parcels use enabled universal providers. There is no dedicated adapter.

Zajel (ZAJEL Courier Services) is a courier in the United Arab Emirates that carries parcels,
freight and on-demand deliveries within the Emirates and abroad, and delivers Emirates ID cards and
government documents. Its site is zajel.com.

## Numbers

Its tracking page's placeholder is ZAJEL and nine digits, a made-up example. No public number is
known, so there is no rule.

## Why there is no adapter

The results page asks the site's `/api/track?q={number}&type=awb` without a session or CAPTCHA.
Every number it does not find, the guide's sample among them, gets HTTP 502 with "Unexpected end of
JSON input": a failure, not a not-found answer. The page then asks the prepaid booking service at
`/services/prepaid/api/shipments/tracking?referenceNumber={number}` for the shipment's events, which
answers the same numbers HTTP 204 with no body; the page reads that as no events there and keeps the
first reply's rows, so it does not say the shipment is unknown either. The first reply's rows carry
dates the site's server has already written as labels, in a format and zone the script does not
show. No public number has shown a known shipment's reply.

## Links

Tracking links carry the number as `q` on the results page with `type=awb`. With `type=mobile` the
page looks up a phone number instead, which the links do not read.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
