# OCK

OCK (ONE CLICK, 触达物流, 触达物流科技（深圳）有限公司) is a Shenzhen cross-border operator of small-parcel lines
for goods that other lines refuse (特货), to Canada, the United States, Europe and Australia. The adapter reads its
own tracker at ock56.com.

## How it works

1. `direct`: one GET to `track.php`, which opens the session (`PHPSESSID` and `guest-cookie` cookies) and holds the
   lookup's address in its script, signed for that session (`query.php?meter=track_query&signature=…&timestamp=…&sign=…`).
   Then one POST of `track_number=<number>` to that address with both cookies and the page as referrer, as the page's
   script sends it. The tracker runs FIRST LINE's software, and both adapters share the request
   ([trackQuery.ts](../first-line/trackQuery.ts)).
2. `retry`: the same pair once more, in a new session, after a request fails to reach the tracker or hangs.

No account, key, CAPTCHA or browser is needed.

## Notes

- The reply is `ok{FGF}` and a block for the number: the number asked, OCK's own system number, and a table of rows,
  each a time, the wording and a place. The tracker often writes a place twice, which the adapter reads once.
- `error{FGF}Number does not exist.` is not found. A lookup without the session's cookies, or with a spent signature,
  answers 验签失败！ alone, and one without the page as referrer 非法提交！: neither says anything about the number.
- The script appends a random `sj` to the address; the tracker answers without it.
- The rows carry no zone. Each is on the clock of its place, and the tracker sorts them by those wall clocks, so a
  flight's departure can be listed above a landing that came hours after it. The adapter keeps the tracker's order.
  Rows in China, and the rows without a place before any row abroad, which are the Shenzhen warehouse's, are dated
  on Beijing's clock: 17TRACK's copies have those instants to the second. So is what the line files ahead of a flight
  under the airport the parcel is bound for ("begin cleance", "Estimated Time of Arrival"), as Yanwen's copies state.
  "Customs Clearance Completed" at Kennedy, on the line to Canada, is in UTC, as Yanwen's and 4PX's copies state. The
  other rows keep their wall clock, in 17TRACK's copies too, which label them UTC, and a lookup dates them by their
  place ([clocks](../../places/README.md#clocks)): a town or a country of one clock gives its own, and a row that names
  only a country of several clocks, such as the United States, takes the clock of the leg the parcel was on.
- The hand-over to the delivery company in the destination country, "Your package has been handed over to the
  courier supplier", is transit. The shared rules would read it as the delivery round, so a scoped rule reads
  universal providers' copies the same way.

## Limitations

The tracker names no delivery company, last-mile number or destination country, and states no status of its own:
the parcel's stage comes from its rows. The system number is not read.

## Numbers

The parcel numbers seen are OCK and eleven digits, and OCK's tracker answered each one asked, among them the
last-mile numbers Yanwen gives its parcels to Canada without naming OCK. No other catalog rule takes the prefix, so
`ock-cn-1` claims the shape at high confidence. No public page shows a whole number: the sample in
[`numbers.json`](numbers.json) is made up in that shape.

## Links

`track.php?number={number}` puts the number in the tracking page's field and looks it up on load, so tracking links
open that address.

## Testing

`npm run test:carriers:live -- carriers/ock-cn`, with `OCK_TRACKING_NUMBER` and optionally `OCK_UNKNOWN_NUMBER` set
outside the repository.
