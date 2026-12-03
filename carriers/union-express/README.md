# Union Express

Union Express parcels are tracked on its own waybill inquiry.

Union Express (联合运通), a freight forwarder in Shenzhen that also trades as CTG, sends express,
air, sea and small-parcel shipments from China to the United States, Canada, the United Kingdom
and Europe, including stock for Amazon's warehouses, and resells UPS, DHL and FedEx. Its site is
szlhyt.com.

## Numbers

No public page shows one of its waybill numbers or states their layout, so there is no rule. The
adapter takes 6 to 40 letters and digits with a digit.

## How it works

1. `direct`: the inquiry page at `https://www.szlhyt.com/package-inquiry`, for its PHP session and the
   CSRF token in its `csrf-token` meta tag, then one POST of the page's form, the number alone as
   `order_sn`, to `/api/queryTracks` with that token and session. No login or CAPTCHA.
2. `retry`: one more try, in a new session, when a request fails to reach the site or hangs.

The reply is `{ code, msg, data }`. With `code` 1 the page reads the scans in `data.trackItems`: time,
wording and place.

- A reply without scans is not found. An unknown number gets `data` with the legs' times alone; the
  page words an empty list 抱歉，我们没有找到您要查找的内容, "nothing found".
- Scans without wording are no history.
- Another `code` is inconclusive, such as 请输入单号！ for an empty number. HTTP 429 is a rate limit; a
  page without the token, a page instead of the lookup's JSON or another HTTP answer is an
  unavailable site.

## Notes

- Scan times come without a zone and keep their wall clocks: the origin warehouse's and the US
  delivery carrier's scans are on their own local times.
- Scans carry no codes. The wording the inquiry page's example history shows, the US delivery
  carrier's in Chinese included, is staged by [statuses.json](statuses.json); other wording by the
  shared rules.
- A place without a letter is dropped: the example history gives `1` as the place of its flight notes.
- The reply does not repeat the number, so it cannot be bound to it. It names no delivery carrier or
  number, and the legs' times in `data.timeCost` are left out.
- No public number is known, so the found reply is synthetic, in the layout the inquiry page's script
  reads, and no rule offers Union Express.

## Links

The waybill query shows its answer in place, so there are no tracking links.

## Testing

Set `UNION_EXPRESS_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/union-express`. The not-found check asks an invented number, or
`UNION_EXPRESS_UNKNOWN_NUMBER` when set.
