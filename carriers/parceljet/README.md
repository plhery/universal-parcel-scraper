# Parceljet

Parceljet parcels are tracked on its own tracking page.

Parceljet (派速捷) is a Guangzhou cross-border logistics company running parcel lines and overseas
warehouses from China, with a Japanese arm. Its site is parceljet.com.

## Numbers

No public page shows a Parceljet number, so there is no rule. The adapter takes 4 to 40 letters,
digits, hyphens and underscores, in upper case.

## How it works

1. `direct`: posts `{ "t": <now>, "serviceBillNo": number }` to
   `admin.parceljet.com/psj-cloud-web/api/method=com.psj.biz.track.get`, as the tracking page at
   `parceljet.com/track` does, without a key, session or CAPTCHA.
2. `retry`: a lookup that fails to reach the tracker, or hangs, is sent once more.

The service answers code 0 with the parcel's record, or another code with a message the page
shows instead. "订单不存在!" is not found; any other message, a compressed reply, an empty one or a
record for another number is inconclusive. HTTP 429 is a rate limit, a block page a challenge and
another HTTP answer an unavailable tracker.

## Notes

- A record gives its rows, each a time and a wording, and its latest row again with its place. The
  place goes on that row; the other rows have none.
- Times are wall clocks without a zone, as the page prints them.
- No wording is known yet, so rows take their stage from the shared wording rules.
- No public number is known, so the found reply is synthetic, in the layout the page's tracking
  view reads.

## Links

The tracking page reads the number from its search field, not from its address, so no address
opens one parcel.

## Testing

Set `PARCELJET_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/parceljet`. The not-found check asks an invented number,
or `PARCELJET_UNKNOWN_NUMBER` when set.
