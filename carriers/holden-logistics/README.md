# Holden Logistics

Holden Logistics parcels use enabled universal providers. There is no dedicated adapter.

Holden Logistics Company Ltd is a cargo and courier company at the JKIA Cargo Centre in Nairobi,
Kenya. It is on the Communications Authority of Kenya's register of licensed postal and courier
operators.

## Numbers

No public page shows a whole number or its layout, so there is no rule.

## Why there is no adapter

The tracker at `holdenlogistics.com/t2/tracking.aspx` is an ASP.NET page that takes up to 25
consignment or reference numbers through a form postback.
[Standard Cargo Express](../standard-cargo-express/README.md) runs the same page on the same
server, so one adapter could serve both. With no public number to check its replies against, there
is no adapter.

## Links

The tracker takes numbers only through its form, so no address opens one shipment.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
