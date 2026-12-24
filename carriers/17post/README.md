# 17Post

17Post (一起投国际物流, 深圳市一起投国际物流有限公司) is a Shenzhen forwarder. Its site is 17post56.com.

## How it works

Its tracker at `17post.kingtrans.cn` is a tenant of the Kingtrans (金创) forwarder platform, over HTTPS, read by the
shared client in [kingtrans.ts](../yinghui/kingtrans.ts) with this carrier's host:

1. `direct`: the page's two requests. `POST /WebTrack?action=list` with the number keeps it in the
   session the page opens; `POST /WebTrack?action=repeat` in that session answers an XML record. No
   account, key, CAPTCHA or browser is needed.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

A track without the partner's number is the tracker's answer for a waybill it does not know.

## Notes

- Rows keep their wall clocks with no instant, as the platform gives no zone. Rows are staged by the
  wordings `statuses.json` records, then by the shared wording rules; a row neither reads has no stage.
- "Documentation Prepared" and "Shipment Finalised" are papers of the export shipment, written at the destination's
  office while the parcel is still between Shenzhen and Hong Kong. They are read as registrations, so the rows without
  a place around them take the clock of the scan before, not that office's. After a movement they keep the parcel in transit.
- The weekly canary probes the tracker page.

## Limitations

- The found record is read in the layout the platform's other tenants give. The live check covers
  the two requests and the not-found answer.
- The result names the delivering carrier only when the partner's number has one carrier's own layout.

## Numbers

Its numbers are EQT, its brand's initials, then the destination's two-letter country code and ten
digits. No other carrier's rule takes that shape, so detection claims 17Post for it. No public page
shows a whole number; the sample in [`numbers.json`](numbers.json) is made up in the shape of a parcel
its tracker answered.

## Links

The tracking page reads the numbers from its `bills` parameter and looks them up on load.

## Testing

Set `SEVENTEEN_POST_TRACKING_NUMBER` (and `SEVENTEEN_POST_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/17post`.
