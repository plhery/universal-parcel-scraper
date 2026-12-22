# GOX

GOX (高迅国际物流) is the Shenzhen branch of the Chengdu Gaoxun group, selling express, sea
consolidation, air freight to Amazon warehouses and lines to Southeast Asia, the Middle East and
the United States. Its site is goxyl.com.

## How it works

Its tracker at gxgj.kingtrans.net is a tenant of the Kingtrans (金创) forwarder platform, read by the
shared client in [kingtrans.ts](../yinghui/kingtrans.ts) with GOX's host:

1. `direct`: the page's two requests. `POST /WebTrack?action=list` with the number keeps it in the
   session the page opens; `POST /WebTrack?action=repeat` in that session answers an XML record. No
   account, key, CAPTCHA or browser is needed.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

A track without the partner's number is the tracker's answer for a waybill it does not know. The
record request without the session answers the platform's error page rather than a record, a schema
failure rather than a missing parcel. A number the record holds as the changed or partner number is
followed to the waybill, which the result gives as the canonical number.

## Notes

- Kingtrans's HTTPS certificate for the tracker has expired, so the adapter and the links read it over
  plain HTTP, which answers the same pages, and the weekly canary lists the carrier instead of probing
  it. Pasted HTTPS links still read.
- The record names the line, kept as the service name, and the destination country. The partner's
  number, the customer's reference, the weight and the piece count are not kept.
- Rows keep their wall clocks with no instant, as the platform gives no zone; a consumer dates them
  by their place. A row keeps the people and phones it names; its stage is read without
  them, and a signer it names is `signed_by`.
- Rows are staged by the shared wording rules. A row they do not read has no stage.

## Limitations

- The found record is read as the platform's layout, which other tenants show: no GOX parcel has
  been seen found, and GOX's own wordings have not been seen. The live check covers the two
  requests and the not-found answer.
- The result names no delivery carrier and does not hand off to the partner's tracker.

## Numbers

No public page shows a GOX number, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name. The tests use
made-up numbers.

## Links

The tracking page reads the numbers from its `bills` parameter and looks them up on load.

## Testing

`GOX_TRACKING_NUMBER=… GOX_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/gox`
