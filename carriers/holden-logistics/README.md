# Holden Logistics

Holden Logistics parcels use enabled universal providers. There is no dedicated adapter.

Holden Logistics Company Ltd is a cargo and courier company at the JKIA Cargo Centre in Nairobi,
Kenya. It is on the Communications Authority of Kenya's register of licensed postal and courier
operators.

## Numbers

No public page shows a whole number or its layout, so there is no rule.

## Why there is no adapter

The tracker at `holdenlogistics.com/t2/tracking.aspx` is an ASP.NET page that takes up to 25
consignment or reference numbers through a form postback. [Standard Cargo
Express](../standard-cargo-express/README.md) runs the same page on the same server, so one adapter
could serve both. The page's header box sends a number to
`t2/tracking.aspx?url=<number>&mode=Shipment` instead. Every lookup, through the form or that
address, fails with HTTP 500 and a database error (`Invalid column name`), so neither a shipment's
reply nor a not-found answer can be read, and there is no adapter.

## Links

The header box's address opens one shipment, but it fails like the form, so the catalog sends people
to the tracking page.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
