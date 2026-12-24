# Tianzheng International Freight

Tianzheng International Freight (深圳市天正国际物流有限公司, TZT) is a Shenzhen forwarder selling
international express, postal small-parcel and dedicated lines from China; its line to Europe
(欧洲专线) hands parcels to DPD UK. Its site, tzgjwl.cn, answers a Cloudflare block page.

## How it works

Its tracker at zstz.kingtrans.cn is a tenant of the Kingtrans (金创) forwarder platform, read by the
shared client in [kingtrans.ts](../yinghui/kingtrans.ts) with Tianzheng's host:

1. `direct`: the page's two requests. `POST /WebTrack?action=list` with the number keeps it in the
   session the page opens; `POST /WebTrack?action=repeat` in that session answers an XML record.
   No account, key, CAPTCHA or browser is needed.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

A track without the partner's number is the tracker's answer for a waybill it does not know. The
record request without the session answers an empty record, a schema failure rather than a missing
parcel. A number the record holds as the partner's is followed to the waybill, which the result
gives as the canonical number.

## Notes

- The tenant's pages carry no firm name. The tie is the site's homepage, whose 运单查询 form posted
  to this tenant ([Wayback, 2018](https://web.archive.org/web/20180906073505/http://www.tzgjwl.cn/)),
  and the TZT prefix of ParcelPanel's sample, which the tenant answers.
- The record's `trackstatus` is the carrier's word on the parcel and gives the stage when the map
  lists it: 200, 签收, is delivered. The sample's record says so while its newest row is the customs
  release in Europe, as the line's staff type the rows by hand. A code the map does not list leaves
  the stage to the rows.
- The partner's number (`transbillid`) becomes `delivery_tracking_number`. When the record's
  `trackurl` is DPD UK's tracking page and the number a DPD UK parcel number, the result names DPD
  UK. The link itself holds a placeholder, not the number, so only its host is read. A number in one
  carrier's own layout names that carrier.
- The record names the line, kept as the service name, and the destination country. Rows keep
  their wall clocks with no instant, as the platform gives no zone; a row's place is a country code.
- The customer's reference, the corporate waybill, the weight and the piece count are not read.

## Limitations

No ETA. DPD UK's own scans are not copied into the record; its tracker has them.

## Numbers

ParcelPanel's sample is TZTEU, ten digits and YQ. It is one sample, so the rule is low; recognition
asks the tracker, which files the parcel when it knows it.

## Links

The tracking page reads the numbers from its `bills` parameter and looks them up on load.

## Testing

`npm run test:carriers:live -- carriers/tianzheng` tracks the public sample, or the number in
`TIANZHENG_TRACKING_NUMBER`, and checks that a string the tracker does not hold, or the number in
`TIANZHENG_UNKNOWN_NUMBER`, reads as not found.
