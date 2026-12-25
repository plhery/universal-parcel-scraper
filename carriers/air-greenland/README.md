# Air Greenland Cargo

Air Greenland carries air freight within Greenland and on international routes.

Detection suggests Air Greenland Cargo first, at low confidence, for eleven digits from 631 whose waybill check digit
passes, and recognition asks its tracker: other carriers' eleven digits can look the same.

The public tracking page calls `/umbraco/api/Calculator/track` with one air
waybill. The adapter requests the English reply and checks that the waybill in
the JSON matches the request. It retains airport locations, flight numbers
shown in the scan descriptions, and the cargo weight.

The reply can repeat scans and report one movement for each group of pieces.
The parser removes duplicate rows, treats an airport handling-agent handover
as a transit event, and only reports delivery when the destination scans
account for the whole shipment. The firm the last of these scans names took the
cargo (`signed_by`); the scans' descriptions leave it out. Scan dates do not
include a year or offset, so the adapter preserves them as displayed in the
carrier's order.

The fixtures come from the carrier's published tracking example and two
University of Copenhagen EastGRIP reports linked in `numbers.json`.

`AIR_GREENLAND_TRACKING_NUMBER=… npm run test:carriers:live -- carriers/air-greenland`
