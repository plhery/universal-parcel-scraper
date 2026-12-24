# Patuen

Patuen parcels are tracked on its own tracker.

Patuen (派通国际物流, Paitong International) is a Guangzhou forwarder shipping online sellers' small parcels
from China to the United States on its own line, duties included, with British and Australian channels,
overseas-warehouse dropshipping and air freight. It hands last legs to posts and couriers. Its site is
patuen.com. It is not [SPT Express](../sptexp/README.md) (速派通).

## Numbers

Its tracker gives no layout or example. No public page shows a Patuen number, so there is no rule.

## How it works

The tracking page posts the numbers, one per line, as `strNumber` to `api.patuen.com/packetTrack/getPTTrack`
without a session or CAPTCHA. The adapter posts the number alone and reads the reply's row for it: the scans'
times, wording and places, and the parcel's status and destination country. A lookup that fails to reach the
tracker or hangs gets one more try.

- A row with no scans and no status is a number the tracker does not hold: not found. The page words it
  暂无消息, "no news".
- A row with a status and no scans has no history yet.
- A reply whose `code` is not 0, or without a row for the number, is inconclusive. HTTP 429 is a rate limit, and
  another HTTP answer an unavailable tracker.

## Notes

- Scans carry no codes, so the shared wording rules stage them. The parcel's status sets the current stage when
  it says delivered, failed delivery or exception; the page's other statuses (in transit, arrived, expired,
  late) leave it to the scans.
- A scan's time without an offset is kept as a wall clock, as the page shows it.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's script reads,
  and no rule offers Patuen.

## Links

The tracking page reads numbers from the browser's storage, not from its address, so no link names one.

## Testing

Set `PATUEN_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/patuen`. The not-found check asks an invented number, or
`PATUEN_UNKNOWN_NUMBER` when set.
