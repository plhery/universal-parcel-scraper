# ShyExpress

ShyExpress (速航易, Suhangyi) is a Hangzhou forwarder that runs cross-border e-commerce lines from China.
Its site, shyexpress.com, sends customers to its tracker at tms.shyexpress.com.

## How it works

1. `direct`: one form post, as the tracking page at `https://tms.shyexpress.com/service/track/list` sends
   it, with no cookie, token or CAPTCHA: the number as `waybillNums` to `/service/track`.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

The reply is `status` "success" with one entry per waybill the tracker holds, each naming its waybill and
transfer numbers. A number it does not hold gets an empty list: that is not found. Any other `status` is a
refusal, which is inconclusive, and an entry that names neither number asked is never read as the parcel.
No number layout is published, so the adapter accepts what the tracker takes: 4 to 40 letters, digits,
hyphens and underscores, with a digit.

## Notes

- A row's time is kept as an instant when the tracker gives epoch milliseconds, as the page's date
  formatting allows, and as its wall clock in `local_time` when it gives a written time.
- Rows are staged by the shared wording rules, on their standard words (`standardInfo`) when given. The
  order's state code, as the page names it, stages the parcel when no row is read, and a completed or
  returned state is kept over a row's wording.
- When the number asked is the transfer number, the waybill number is the canonical number.
- The page's columns name the channel (运输渠道), which is the service, the destination country (目的国家)
  and the transfer number (转单号), under which the parcel goes on: it is the delivery number, without a
  carrier, as the tracker names none.

## Limitations

- The found reply is read as the tracking page's script reads it: no ShyExpress parcel has been seen
  found, so the fixture is synthetic and its wordings are not the firm's. The live check covers the
  endpoint and its not-found answer.
- No delivery estimate or weight, and no delivery carrier.

## Numbers

No public page shows a ShyExpress number, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The tracking page opens the number from its `waybillNum` parameter.

## Testing

Set `SHYEXPRESS_TRACKING_NUMBER` (and `SHYEXPRESS_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/shyexpress`.
