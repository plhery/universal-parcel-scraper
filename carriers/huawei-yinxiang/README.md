# Huawei Yinxiang

Huawei Yinxiang (华威印象) is a Guangzhou forwarder for cross-border e-commerce, selling postal
parcel lines, international express and air and sea lines to the United States, Canada, Europe and
other regions. Its site is huawei138.cn.

## How it works

Its tracker at hwyx.kingtrans.net is a tenant of the Kingtrans (金创) forwarder platform, read by the
shared client in [kingtrans.ts](../yinghui/kingtrans.ts) with Huawei Yinxiang's host:

1. `direct`: the page's two requests. `POST /WebTrack?action=list` with the number keeps it in the
   session the page opens; `POST /WebTrack?action=repeat` in that session answers an XML record. No
   account, key, CAPTCHA or browser is needed.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

A track without the partner's number is the tracker's answer for a waybill it does not know. The
record request without the session answers an empty record, a schema failure rather than a missing
parcel. A number the record holds as the changed or partner number is
followed to the waybill, which the result gives as the canonical number.

## Notes

- The record names the line, kept as the service name, and the destination country. The partner's
  number, the customer's reference, the weight and the piece count are not kept.
- Rows keep their wall clocks with no instant, as the platform gives no zone; a consumer dates them
  by their place. Clauses that name a person or give a phone stay in the row's words, and the
  stage is read without them.
- Rows are staged by the wordings `statuses.json` records, with a flight's days and airports read as ellipses, then by the
  shared wording rules. A row neither reads has no stage; a flight's estimated departure is a notice.

## Limitations

- No public page shows a found Huawei Yinxiang parcel, so the live check covers the two requests and
  the not-found answer.
- The result names no delivery carrier and does not hand off to the partner's tracker.

## Numbers

Its waybills have `HW`, its initials, ten digits and `SZ`, the platform's layout of a tenant prefix,
ten digits and a two-letter ending, as Longmao International's `LONGM…YQ` has. Rule
`huawei-yinxiang-1` claims that layout. No public page shows one; the sample is made up in the
shape of a parcel its tracker answered. Spring GDS's `HW` numbers have nine digits and no ending.

## Links

The tracking page reads the numbers from its `bills` parameter and looks them up on load.

## Testing

`HUAWEI_YINXIANG_TRACKING_NUMBER=… HUAWEI_YINXIANG_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/huawei-yinxiang`
