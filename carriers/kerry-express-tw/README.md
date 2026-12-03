# KE 嘉里快遞

KE 嘉里快遞 parcels are tracked on its own tracker.

KE 嘉里快遞 (Kerry Express Co., Ltd.), founded in 1984, delivers express parcels and home deliveries in
Taiwan from its own branches along the west coast, and reaches the rest of the island through the
network of [Kerry TJ](../kerry-tj/README.md), whose group it joined. It also carries valuables and
cash-on-delivery parcels and runs a motorbike courier in cities. Its site is kerryexpress.com.tw.

## Numbers

Its tracker takes waybill numbers of eight, ten or eleven digits; the last has the shape of Kerry TJ's numbers too.
Many carriers' rules read these shapes, so there is no rule.

## How it works

The tracker's form asks for a picture code, then sends the browser to
`/tools/positchecking_listForKtj.aspx?searchNumber=<number>`. That page's script posts the number, as a JSON string,
with `Action=getKtjData` to `/Handler.aspx`, which reads Kerry TJ's records. The handler needs neither the picture
code nor a session, so the adapter posts to it directly.

- The reply is a JavaScript object literal whose `msg` is a JSON string. The adapter reads it as data and never
  runs it.
- A number the handler holds gets one entry with its rows newest first: the status name, date, time and station.
  A number it does not hold gets an empty `result`: not found.
- A reply that is not a success, or whose `statusCode` is not 200, is inconclusive. HTTP 429 is a rate limit.

## Notes

- Rows carry a status name without a code. The map holds the delivered names that Kerry TJ's tracker showed in
  archived lookups; other names go to the shared wording rules, and a name neither knows stays unstaged.
- Every station is in Taiwan, so dates and times are kept as wall clocks. A three-digit year is a Minguo year.
- The tracker keeps three months, so no public number finds a parcel and the found reply is synthetic, in the
  layout the list page's script reads.

## Links

`positchecking_listForKtj.aspx?searchNumber={number}` opens one parcel's list.

## Testing

Set `KERRY_EXPRESS_TW_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/kerry-express-tw`. The not-found check asks an invented number, or
`KERRY_EXPRESS_TW_UNKNOWN_NUMBER` when set.
