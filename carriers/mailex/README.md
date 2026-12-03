# Mailex

Mailex parcels are looked up on its own tracker, which hands them to Korea Post.

Mailex (매일택배), based in the Toronto area with branches across Canada, sends parcels from Canada to
Korea by air, where Korea Post delivers them. Its site is mailexglobal.com.

## Numbers

Its air waybills are eleven digits, printed in groups of four, two and five, a shape other networks
print, so there is no rule. In Korea the parcel travels on a Korea Post number.

## How it works

The tracking form on mailexglobal.com posts `q=s` and the waybill as `order_no` to
`www.mailexglobal.com/hawb/data.php`, without a session or CAPTCHA. The reply gives only the Korea Post
number the parcel travels under, and the page opens Korea Post's tracking with it. The adapter posts the
waybill alone; a lookup that fails to reach the tracker or hangs gets one more try.

- Code 0 with a Korea Post number, thirteen digits or an international postal item, is a parcel without
  history of its own that names Korea Post and that number, so Korea Post's tracker takes over.
- Code 3, "검색된 데이타가 없습니다" (no data found), is not found.
- Another code, such as 1 for a query the service refuses, is inconclusive. HTTP 429 is a rate limit, and
  another HTTP answer an unavailable tracker.

## Notes

- The service refuses fewer than ten digits; the adapter takes the eleven the site documents, with or
  without the printed hyphens.
- A number in the reply that is not Korea Post's is kept as the onward number without naming a carrier.
- No public waybill is known, so the found reply is synthetic, in the layout the tracking page's script
  reads, and no rule offers Mailex.

## Links

The tracker has no per-shipment address, so there are no tracking links.

## Testing

Set `MAILEX_TRACKING_NUMBER` outside the repository for a known waybill and run
`npm run test:carriers:live -- carriers/mailex`. The not-found check asks an invented waybill, or
`MAILEX_UNKNOWN_NUMBER` when set.
