# News Pack India

News Pack India is a courier and logistics company in Andheri East, Mumbai, delivering across India and abroad. Its site is newspackindia.com. The adapter reads the lookup its tracking page makes. Select the carrier explicitly.

## How it works

1. `direct`: one `POST https://xpresion.newspackindia.com/api/v1/Tracking/Tracking`, the open JSON service of Xpresion, a courier management
   system, with the number in `AWBNo`, `Type` `A` for an air waybill, `RequiredUrl` `yes` and the fixed login
   the tracking page sends for every visitor. There is no cookie, session, CAPTCHA or browser.

[xpresion.ts](../airwings-india/xpresion.ts) reads the service for every courier on Xpresion, given its host, login
and forwarding fields.

## Notes

- The shipment must be the number asked. An unknown number gets HTTP 200 with "AWB does not exist" and no
  shipment, read as not found. Any other refusal, a 404, a page instead of JSON or a malformed reply is a
  failure, never a missing shipment. A listed shipment without scans has no history and still hands on its
  forwarding number.
- Scans carry a date and a time of day without a zone, from News Pack India's offices and the forwarding carrier
  abroad, so they stay wall clocks.
- The page's "Forwarding No." (`VendorAWBNo1`) is the forwarding carrier's number for the parcel. The adapter hands it on, and names the carrier when its name or link is a catalog carrier and the number has that carrier's shape.
- No News Pack India scan wording is recorded, so scans are staged by the shared wording rules alone.
- `ReceiverName`, filled at the delivery, is read as who took the parcel. The shipper and consignee names, the
  reference, the weight, the delivery summary and the proof-of-delivery image are in the reply and not read. The
  expected delivery date is listed as an unread estimate.

## Limitations

- No live sample is known. The found layout is the shared reader's, from PXC Pacific Global's replies, and the
  found fixture is synthetic; only the unknown-number reply is News Pack India's own.
- The service's reference lookup, `Type` `R`, is not used.
- The page shows `VendorAWBNo2` as the forwarding number when `VendorAWBNo1` is empty; the adapter reads `VendorAWBNo1` only.

## Numbers

Its tracker takes an air waybill as free text, and its site gives no layout. No public page shows a News Pack India
number, so there is no rule. The last-mile carrier's number on a forwarded parcel belongs to that carrier.

## Links

The tracking page takes the number only from its form, so no address opens one parcel.

## Testing

`npm run test:carriers:live -- carriers/news-pack-india` asks the invented number `NP0000000417`, or
`NEWS_PACK_INDIA_UNKNOWN_NUMBER`, and expects not found. Set `NEWS_PACK_INDIA_TRACKING_NUMBER` outside the repository to read a
shipment too.
