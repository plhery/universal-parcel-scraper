# MTE Xpress

MTE Xpress is a South African road and air freight courier based in Germiston, Johannesburg.

## Retrieval

The guest Ship Logic portal reads its provider id from the public provider directory. The
adapter sends the reference and MTE Xpress's provider id to its shipment lookup. It requires a
single shipment from that provider with the same waybill or short reference. The service's
HTTP 404 naming the requested reference means it has no result for that reference. The reader, in
[`shiplogic.ts`](shiplogic.ts), serves every courier tracked on its own Ship Logic portal, such as
[Citi-Sprint](../citi-sprint/README.md), with that courier's API host and provider id.

The adapter reads shipment-level scans and keeps the offset in each scan's timestamp. It uses
the shipment status for the summary and keeps the service level. Status codes and their
wording are Ship Logic's, read as [Internet Express](../internet-express/README.md) reads
them, and the operational events the portal hides stay out. The estimate is the shipment's
delivery window while it is on its way, dropped once the shipment waits for pickup, is delivered,
returned or in exception, or once a scan is newer than the window. The recipient is `delivery_to`,
unless it holds a digit, as a house number does, or names a locker, kiosk, counter or door.
`collection_from` is not read as the sender: at
[The Courier Guy](../the-courier-guy/README.md), on the same platform, it is as often the courier's
own locker or a house number. Piece scans and free-text scan notes are omitted.

Ship Logic limits tracking requests from one IP address across its portals. Past the limit it
answers HTTP 429 with "Rate limit reached for tracking", which the adapter reports as rate
limited, never as a missing shipment.

## Testing

`MTE_XPRESS_TRACKING_NUMBER=… MTE_XPRESS_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/mte-xpress`
