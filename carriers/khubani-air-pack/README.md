# Khubani Air Pack

KHUBANI Air Pack (KAP) is a courier and cargo company headquartered in Jaipur that has served all
of India for over twenty years. Its site is khubaniairpack.com. Select the carrier explicitly.

## How it works

1. `direct`: one `POST https://xpresion.khubaniairpack.com/api/v1/Tracking/Tracking`, the open JSON
   service of Xpresion, a courier management system, with the number in `AWBNo`, `Type` `A` for an
   air waybill, `RequiredUrl` `yes` and the fixed login the tracking page sends for every visitor.
   There is no cookie, session, CAPTCHA or browser.

The reply is read by the shared Xpresion reader in [Airwings India's xpresion.ts](../airwings-india/xpresion.ts),
with Khubani Air Pack's host, login, forwarding fields and stages.

## Notes

- No public Khubani Air Pack number is known, so the found fixture is synthetic: the fields the page's
  script reads, in the reply layout PXC Pacific Global's Xpresion service returns. The live check
  covers the request and the not-found answer.
- The shipment must be the number asked. An unknown number gets HTTP 200 with "AWB does not exist"
  and no shipment, read as not found. Any other refusal, a 404, a page instead of JSON or a malformed
  reply is a failure, never a missing shipment.
- Scans carry a date and a time of day without a zone, so they stay wall clocks.
- The page's "Delivery AWB No." is the forwarding carrier's number, which the adapter hands on.
- Scans are staged by the wording [statuses.json](statuses.json) records, then by the shared wording
  rules.
- The receiver's name is read as who took the parcel, once it is delivered. The consignee's name, the
  booking and delivery dates and the proof-of-delivery image are in the reply and not read.

## Limitations

- The page's reference lookup and its several-numbers search are not used; one air waybill is asked
  at a time.

## Numbers

Its tracking page takes one or more air waybill numbers. No public page shows one, so there is no
rule.

## Links

`www.khubaniairpack.com/tracking.html?awbno=<number>` looks the number up on load, and the library
reads the number from `awbno`.

## Testing

Set `KHUBANI_AIR_PACK_TRACKING_NUMBER` and optionally `KHUBANI_AIR_PACK_UNKNOWN_NUMBER` outside the
repository and run `npm run test:carriers:live -- carriers/khubani-air-pack`.
