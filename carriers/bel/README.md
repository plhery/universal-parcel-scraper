# BEL

BEL (北俄国际, 北俄供应链) runs e-commerce lines from China to Russia, with warehouses in Russia and
hand-offs to Russian Post, CDEK and the marketplaces. Its site is 8256ru.com.

## How it works

Its tracker at 8256.kingtrans.cn is a tenant of the Kingtrans (金创) forwarder platform, read by
the shared client in [kingtrans.ts](../yinghui/kingtrans.ts) with BEL's host and status map:

1. `direct`: the page's two requests. `POST /WebTrack?action=list` with the number keeps it in the
   session the page opens; `POST /WebTrack?action=repeat` in that session answers an XML record.
   No account, key, CAPTCHA or browser is needed.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

A track without the partner's number is the tracker's answer for a waybill it does not know. The
record request without the session answers an empty record, a schema failure rather than a
missing parcel. The tracker also finds a waybill by the delivering carrier's number, which the
result then gives with BEL's waybill as the canonical number.

## Notes

- The rows are BEL's own, in English and Russian, from its warehouse in China through customs to
  the hand-over in Moscow, then CDEK's scans in Russian on the line seen. Each wording seen is in
  [statuses.json](statuses.json); another goes through the shared wording rules.
- Where the place goes, BEL's own rows say `warehouse` or carry a slash; neither is kept as a
  place.
- The record names the line (`中俄经济`, the China–Russia economy line), kept as the service name,
  and the destination country.
- Rows keep their wall clocks with no instant: BEL writes China's for its rows there, and CDEK's
  scans carry the clock of their Russian office. A consumer dates them by their place.

## Limitations

- The record names the delivering carrier's number and the line's hand-off (`直发CDEK`). The result
  names a delivering carrier only when that number has one carrier's own layout, and CDEK's ten
  digits are many carriers'.
- The customer's reference, the weight and the piece count are not read.

## Numbers

The public sample is `BEL` and nine digits. The prefix is the company's name, but one sample does
not settle the series, so there is no rule and the adapter answers explicit selection. The sample
and its source are in [numbers.json](numbers.json).

## Links

The tracking page reads the numbers from its `bills` parameter and looks them up on load.

## Testing

`BEL_TRACKING_NUMBER=… BEL_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/bel/`
