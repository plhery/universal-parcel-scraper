# Jiehang International Logistics

Jiehang International Logistics (杰航国际物流), based in Shenzhen since 2005, ships online
sellers' orders from China to their buyers on its own lines, takes stock to Amazon's warehouses,
resells international express and runs overseas warehouses. Its site was jiehang.net, which opens
its host's page for expired sites now, so the catalog gives no help page. The tracker still answers.

## How it works

Its tracker at xt.jiehang.net, the only one the site linked, is a tenant of the Kingtrans (金创)
forwarder platform, read by the shared client in [kingtrans.ts](../yinghui/kingtrans.ts) with
Jiehang's host:

1. `direct`: the page's two requests. `POST /WebTrack?action=list` with the number keeps it in the
   session the page opens; `POST /WebTrack?action=repeat` in that session answers an XML record. No
   account, key, CAPTCHA or browser is needed.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

The adapter asks the tracker over plain HTTP, which answers the same as HTTPS: the HTTPS host's
certificate chain ends in Comodo's AAA Certificate Services root, which Node does not trust.

A track without the partner's number is the tracker's answer for a waybill it does not know. The
record request without the session answers an empty record, a schema failure rather than a missing
parcel. A number the record holds as the changed or partner number is followed to the waybill, which
the result gives as the canonical number.

## Notes

- The record names the line, kept as the service name, and the destination country. The partner's
  number, the customer's reference, the weight and the piece count are not kept.
- Rows keep their wall clocks with no instant, as the platform gives no zone; a consumer dates them
  by their place. A row keeps the people and phones it names; its stage is read without
  them, and a signer it names is `signed_by`.
- Rows are staged by the shared wording rules. A row they do not read has no stage.

## Limitations

- The found record is read as the platform's layout, which other tenants show: no Jiehang parcel
  has been seen found, and Jiehang's own wordings have not been seen. The live check covers the two
  requests and the not-found answer.
- The result names no delivery carrier and does not hand off to the partner's tracker.

## Numbers

Its tracker shows its own waybill number and the number of the carrier that delivers the last
leg. No public page shows one of its numbers or states their layout, so there is no rule and
detection never offers the carrier: parcels reach it by an explicit carrier or a universal
provider's carrier name. The tests use made-up numbers.

## Links

The tracker posts numbers from its form, so there are no tracking links.

## Testing

`JIEHANG_TRACKING_NUMBER=… JIEHANG_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/jiehang`
