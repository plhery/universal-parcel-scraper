# AICS

AICS Logistics Pvt. Ltd., formerly Arihant International Courier Service, is an international
courier and consolidator in Surat, India, that sends shipments abroad and hands them to partner
networks for delivery. Its site is aics.in. Select the carrier explicitly.

## How it works

1. `direct`: one `POST /api/v1/Tracking/Tracking` on one of two open JSON services of Xpresion, a
   courier management system, as the tracking page picks them: `franchise.arihantcourier.com` for a
   number that starts with 30, `ship.arihantcourier.com` for any other. The number goes in `AWBNo`
   with `Type` `R`, `ShowAllFields` `Yes` and the fixed login the page sends every visitor for that
   service. There is no cookie, session, CAPTCHA or browser.

The reply is read by the shared Xpresion reader in [Airwings India's xpresion.ts](../airwings-india/xpresion.ts),
with AICS's hosts, logins, request fields, forwarding fields and stages.

## Notes

- No public AICS number is known, so the found fixture is synthetic: the fields the page's script
  reads, in the reply layout PXC Pacific Global's Xpresion service returns. The live check covers the
  request and both services' not-found answer.
- The shipment must be the number asked. An unknown number gets HTTP 200 with "AWB does not exist"
  and no shipment, read as not found. Any other refusal, a 404, a page instead of JSON or a malformed
  reply is a failure, never a missing shipment.
- Scans carry a date and a time of day without a zone, from AICS and the delivering partner abroad,
  so they stay wall clocks.
- The page's "Delivery Number" is the delivering partner's number. The adapter hands it on and names
  the partner when its name is a catalog carrier and the number has that carrier's shape.
- Scans are staged by the wording [statuses.json](statuses.json) records, then by the shared wording
  rules. The records come from the list of partner wordings the page shows as exceptions.
- The page's estimated delivery date is computed in the browser from another AICS service and is not
  read.
- The receiver's name is read as who took the parcel, once it is delivered, and the service is read. The
  consignee's name, the booking and delivery dates and the shipment mode are in the reply and not read.

## Limitations

- The page asks by reference. A reply whose air waybill differs from the number asked is left open,
  not read as that shipment.

## Numbers

Its tracking page takes an AWB or tracking number as free text. No public page shows one or states
their layout, so there is no rule.

## Links

Tracking links carry the number as `tracking_number` on the tracking page, which looks it up on load.

## Testing

Set `AICS_TRACKING_NUMBER` and optionally `AICS_UNKNOWN_NUMBER` and `AICS_FRANCHISE_UNKNOWN_NUMBER`
outside the repository and run `npm run test:carriers:live -- carriers/aics`.
