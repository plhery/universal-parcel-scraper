# Chic Express

Chic Express parcels are tracked on its own tracker.

Chic Express (起客国际物流) is a Hangzhou forwarder that ships parcels and freight from China to the
Gulf states and the wider Arab world by air and sea, duties paid, and runs overseas warehouses.

## Numbers

No public page shows a Chic Express number, so there is no rule.

## How it works

The tracking page asks `www.chicexpressglobal.com/api/common/v1/tracking/query/{number}` without a session or
CAPTCHA and lists the reply's `data.details`: a row per scan with its time, place and English wording. A lookup
that fails to reach the tracker or hangs gets one more try.

- A number the service does not hold gets `code` 11001 and 运单号不存在 ("no such waybill number"): not found.
- A found reply without scans has no history yet. Any other answer is inconclusive. HTTP 429 is a rate limit,
  and another HTTP answer an unavailable tracker.

## Notes

- Rows carry a code the page only keys them by, so the shared wording rules stage the scans.
- A scan's time without an offset is kept as a wall clock, as the page shows it.
- The reply names the destination country, which the adapter leaves out.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's script reads,
  and no rule offers Chic Express.

## Links

The tracking page reads numbers from its `s` parameter. Its address keeps the trailing slash:
without it the site redirects to plain HTTP.

## Testing

Set `CHIC_EXPRESS_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/chic-express`. The not-found check asks an invented number, or
`CHIC_EXPRESS_UNKNOWN_NUMBER` when set.
