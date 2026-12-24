# Yousheng International Express

Yousheng International Express parcels are tracked on its own tracker.

Yousheng International Express (美国优胜速递, Yoseus) is a forwarder in Monterey Park, California, shipping
online shoppers' parcels from the United States to China. Its site is yoseus.com.

## Numbers

Its site gives no number layout. kuaidi100's page for the carrier gives a number as the example to type; the
tracker drops a parcel some time after it ends, and no longer holds that one. One number does not show a layout, so
there is no rule.

## How it works

The tracking dialog on its home page asks `www.yoseus.com/api/me/get_express?order_no={number}` without a
session or CAPTCHA, and lists the reply's `data.list`: a row per scan with its time and wording. A lookup that
fails to reach the tracker or hangs gets one more try.

- A number the service does not hold gets `code` 1 and, in `data`, its own `code` -1 with 没有此单号 ("no such
  number"): not found.
- An empty list has no history yet. Any other answer is inconclusive. HTTP 429 is a rate limit, and another
  HTTP answer an unavailable tracker.

## Notes

- Scans carry no codes, so the shared wording rules stage them. A scan's time without an offset is kept as a
  wall clock, as the dialog shows it.
- After customs the tracker relays the Chinese courier's rows, its city in brackets first; that city is the
  scan's place. Its own rows give its staff's phones, and the courier's rows name the courier and the signer:
  all are kept, and a row is staged without them, as for [360 Zebra](../360zebra/README.md). A row with nothing
  else has no stage and leaves the parcel where it was. The named courier and
  signer are result fields.
- The service answers a PHP error page instead of JSON when asked with `Accept-Language: *`, which fetch sends
  by default, so the adapter sends a browser's language list.
- The reply does not repeat the number, so the adapter cannot check that it answers for the number asked.
- The found reply in the tests is synthetic, in the layout the dialog's script reads.

## Links

Its tracker has no address for a single number, so no link names it.

## Testing

Run `npm run test:carriers:live -- carriers/yoseus`. The history check reads the public sample unless
`YOSEUS_TRACKING_NUMBER` names another number. The not-found check asks an invented number, or
`YOSEUS_UNKNOWN_NUMBER` when set.
