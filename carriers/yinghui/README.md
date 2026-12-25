# Yinghui International

Yinghui International (深圳市英荟国际物流有限公司, 英荟国际) is a Shenzhen forwarder selling sea
freight lines to Europe. It takes goods into its warehouse in China, ships them in containers to a
European port, clears them and hands them to a delivery partner, DHL on the lines seen so far, from
its warehouse there. Its site is yinghuiguoji.com.

## Numbers

Its waybills read `YHGJWL`, four digits, `S` and three digits. The prefix spells the company's
initials, so the rule is high confidence.

## Retrieval

Its tracker at yinghui.kingtrans.net is a tenant of the Kingtrans (金创) forwarder platform. The
page posts the numbers to `/WebTrack?action=list`, which keeps them in the session it opens, then
asks `/WebTrack?action=repeat` in that session for an XML record. The adapter makes the same two
requests; the record request without that session answers an empty record, which the adapter
reports as a schema failure, not as a missing parcel. A record without the partner's number is the
tracker's answer for a waybill it does not know. The client in [kingtrans.ts](kingtrans.ts) takes
the tenant's host and status map, so other Kingtrans tenants can reuse it.

The record names the waybill, its changed number and the partner's number, the line and the
destination country. The adapter follows a number the record holds as the changed or partner number
and reports the waybill as the canonical number. A partner's number other than the waybill, which the
page shows beside it, is the delivering carrier's when it has one carrier's own layout. The
customer's reference is never read, nor the weight, which has no unit and which the page does not show.

## Statuses and clocks

The rows are the staff's words for each step and the delivery partner's scans, both in Chinese.
Rows that name a port, the vessel's position or a date are listed in [statuses.json](statuses.json)
with an ellipsis in their place; other text goes through the shared wording rules. Clauses that name
a person or give a phone stay in the row's words, and the stage is read without them; the name after
签收人 or 代收人 is who took the parcel.

The rows give no zone, and all but the platform's own stand eight hours early: Yinghui imports
them, and the import turns every wall clock to UTC from China's, the port's and DHL's abroad too, so
that a day without an hour reads 16:00 the day before. The adapter gives the eight hours back. The
staff then write China's clock and the scans abroad keep the facility's, as a wall clock with no
instant; the rows on where the vessel is are the staff's, on China's clock whatever sea they name.
The platform's own step, timed to the second, is China's as it stands. The other Kingtrans tenants
seen write the wall clock itself.

## Limitations

The partner's number for the last mile has matched the waybill on the lines seen so far, so no
result has named DHL.

## Testing

Yinghui publishes no sample number, so the live test reads a waybill from outside Git:

`YINGHUI_TRACKING_NUMBER=... npm run test:carriers:live -- carriers/yinghui`
