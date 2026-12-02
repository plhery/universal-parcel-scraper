# BlueBull

BlueBull (蓝牛国际物流, Shenzhen) is a forwarder that runs cross-border e-commerce lines from China.
Its site, www.bluebullcn.com, has its own logistics query page.

## How it works

1. `direct`: one multipart form post, as the query page at `https://www.bluebullcn.com/logistics-query`
   sends it, with no cookie, token or CAPTCHA: the number as `deliverySearch` to `/web/logistics/search`.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

The reply is `succ` true with code 200 and the number's rows, newest first. A number the tracker does not
hold gets no rows: that is not found. Any other answer is a refusal, which is inconclusive. The rows name
no number, so the reply is read as the parcel's only because the request asks for that number alone.
No number layout is published, so the adapter accepts what the tracker takes: 4 to 40 letters, digits,
hyphens and underscores, with a digit.

## Notes

- A row's time is kept as its wall clock in `local_time`, or as an instant when the tracker gives epoch
  milliseconds.
- Rows are staged by the shared wording rules, on their English words when given, else the Chinese ones.

## Limitations

- The found reply is read as the query page's script reads it: no BlueBull parcel has been seen found, so
  the fixture is synthetic. The live check covers the endpoint and its not-found answer.
- No places, delivery estimate or weight, and no delivery carrier.

## Numbers

No public page shows a BlueBull number, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name.

## Testing

Set `BLUEBULL_TRACKING_NUMBER` (and `BLUEBULL_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/bluebull`.
