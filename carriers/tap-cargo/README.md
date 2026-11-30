# TAP Air Cargo

TAP Air Cargo shipments use enabled universal providers. There is no dedicated adapter.

TAP Air Cargo is the freight arm of TAP Air Portugal, carrying cargo on its passenger network from Lisbon and
Porto. Its site, tapcargo.com, tracks its air waybills.

## Numbers

Its air waybills are the prefix 047 and eight digits. No public page shows one, so there is no rule.

## Why there is no adapter

The home page's e-Tracking tab posts the waybill as JSON, `{"AirwayBillNumber":"047<serial>"}`, to
`/api/cargo/cargo-flight-list?functionName=retrieveCargoETracking`, without a login. An unknown waybill gets HTTP 400
with "Could not find AWB". No public number is known to see a found reply.

## Links

The tracker takes the number only from its form, so no address opens one shipment.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
