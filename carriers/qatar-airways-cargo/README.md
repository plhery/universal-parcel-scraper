# Qatar Airways Cargo

Select Qatar Airways Cargo and enter the full master air waybill including its 157 prefix. The [guest shipment tracker](https://www.qrcargo.com/s/track-your-shipment) accepts the eight-digit serial next to the prefix.

Detection suggests Qatar Airways Cargo first, at low confidence, for eleven digits from 157 whose waybill check digit
passes, and recognition asks its tracker: other carriers' eleven digits can look the same.

## Retrieval

The adapter loads the public Salesforce page to get its current framework identifiers and submits the same guest master air waybill lookup as the form. It uses no account credentials or cookies. The returned document type, prefix and serial must match the search.

The history uses the cargo movement feed. It keeps the displayed clock and station for each scan and collapses repeated scans with the same timestamp, station and movement code. The weight comes from the waybill's own line, which gives it in kilograms. Flight schedules, the piece count and the volume are excluded. Notification of arrival is kept as an in-transit milestone until a delivery scan establishes handover.

## Testing

`QATAR_AIRWAYS_CARGO_TRACKING_NUMBER=… QATAR_AIRWAYS_CARGO_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/qatar-airways-cargo`
