# Yousheng International Express

Yousheng International Express parcels are tracked on its own tracker.

Yousheng International Express (美国优胜速递, Yoseus) is a forwarder in Monterey Park, California, shipping
online shoppers' parcels from the United States to China. Its site is yoseus.com.

## Numbers

Its site gives no number layout. No public page shows a Yousheng International Express number, so there is no
rule.

## How it works

The tracking dialog on its home page asks `www.yoseus.com/api/me/get_express?order_no={number}` without a
session or CAPTCHA, and lists the reply's `data.list`: a row per scan with its time and wording. A lookup that
fails to reach the tracker or hangs gets one more try.

- A number the service does not hold gets `code` 1 and, in `data`, its own `code` -1 with 没有此单号 ("no such
  number"): not found.
- An empty list has no history yet. Any other answer is inconclusive. HTTP 429 is a rate limit, and another
  HTTP answer an unavailable tracker.

## Notes

- Scans carry no codes or places, so the shared wording rules stage them. A scan's time without an offset is
  kept as a wall clock, as the dialog shows it.
- The service answers a PHP error page instead of JSON when asked with `Accept-Language: *`, which fetch sends
  by default, so the adapter sends a browser's language list.
- The reply does not repeat the number, so the adapter cannot check that it answers for the number asked.
- No public number is known, so the found reply is synthetic, in the layout the dialog's script reads, and no
  rule offers Yousheng.

## Links

Its tracker has no address for a single number, so no link names it.

## Testing

Set `YOSEUS_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/yoseus`. The not-found check asks an invented number, or
`YOSEUS_UNKNOWN_NUMBER` when set.
