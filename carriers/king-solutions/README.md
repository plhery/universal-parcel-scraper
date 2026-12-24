# King Solutions

King Solutions is a third-party logistics company in Dayton, Minnesota. It manages truckload and
less-than-truckload freight, consolidates shipments, delivers the final mile and enters mail at
USPS destination facilities. It gives shipments its own King pro numbers. Its site is
kingsolutionsglobal.com.

## Numbers

The only public example is SO, nine digits and SO, from an aggregator, so there is no rule.

## Retrieval

The guest page looks up one or more PRO numbers through KingREST. The adapter requests one and checks the matched King or carrier PRO against the shipment record. The shipment status and actual delivery date come from the summary. Dated external notes are kept in time order, including dispatch updates entered after delivery. The record's consignee, town, state and ZIP code are the recipient, and its pickup name the sender. The line that hauls the shipment and its own PRO are the delivery partner when the catalog knows the line. The estimated delivery's day is read while the shipment is on its way, not its hour, which only repeats the pickup's. The weight has no unit and is not read. The notes are written by hand: who signed, on a delivery's note, is `signed_by`; a note holding a code is left out, and the history is then marked incomplete. The fixture is the KingREST reply for the public example in `numbers.json`.

## Testing

`KING_SOLUTIONS_TRACKING_NUMBER=… KING_SOLUTIONS_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/king-solutions`
