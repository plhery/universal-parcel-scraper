# Lianhang Supply Chain

Lianhang Supply Chain (深圳联行供应链) is a Shenzhen forwarder for cross-border e-commerce sellers, with air and sea
lines and warehousing in China. Its site, szlxgyl.com, serves plain HTTP only; its tracking page on `api.szlxgyl.com`
answers over HTTPS.

## How it works

1. `direct`: one `GET https://api.szlxgyl.com/index/tracknumber/getTrackingByNos?nos={number}`, as the tracking
   page `index/tracknumber/track?nos={number}` sends it on load. It needs no cookie, key, CAPTCHA or
   browser.
2. `retry`: one more request after a network failure or a timeout. The first gets half of the
   budget.

- The tracker is [CTTYEX's](../cttyex/README.md) system, and the adapter reads it with CTTYEX's
  tracker and parser on this carrier's host: a JSON array with an item per number asked, holding the
  summary's status, the countries and the scans, newest first. The item must echo the whole number in
  capitals. An array encoded once more as a JSON string, as some of the system's trackers send a
  known number's, is decoded first.
- An unknown number is HTTP 200 with the status "查询不到" and no scans. Only that answer is not
  found. A redirect or a 404 is a moved route, a browser check in place of the reply is a challenge,
  and any other reply that is not the expected JSON is a schema failure.

## Notes

- The history after the order's registration is the system's script, not scans. The adapter holds it
  back as planned steps, as [CTTYEX's README](../cttyex/README.md#the-script) explains.
- Rows keep their wall clocks with no instant: the reply names no clock, and one parcel's rows go from
  China to the delivery abroad. Rows are staged by the system's wording, as CTTYEX's map reads it, else
  by the shared wording rules; a row neither reads has no stage.

## Limitations

- No delivery estimate, weight, delivery partner or partner number.

## Numbers

Its waybills are `LXGYL`, the initials of its Chinese name (联行供应链, as in its domain), ten digits and `CN`;
`lianhang-1` claims them. Other layouts reach it by an explicit carrier, its tracking link or a universal
provider's carrier name.

## Links

Tracking links open the tracking page with the number as `nos`.

## Testing

Set `LIANHANG_TRACKING_NUMBER` (and `LIANHANG_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/lianhang`.
