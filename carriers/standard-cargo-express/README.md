# Standard Cargo Express

Standard Cargo Express parcels use enabled universal providers. There is no dedicated adapter.

Standard Cargo Express of Nairobi ships cargo to Kenya from its warehouses in Guangzhou and Dubai.
It is on the Communications Authority of Kenya's register of licensed postal and courier operators.

## Numbers

No public page shows a whole number or its layout, so there is no rule.

## Why there is no adapter

The tracker at `standardcargoexpress.co.ke/t2/tracking.aspx` is the ASP.NET page that [Holden
Logistics](../holden-logistics/README.md) runs, on the same server; the two sites also give the same
postal address and WhatsApp number. It takes up to 25 consignment or reference numbers through a
form postback; the header box sends a number to `t2/tracking.aspx?url=<number>&mode=Shipment`
instead. Every lookup, through the form or that address, fails with HTTP 500 and a database error
(`Invalid column name`), so neither a shipment's reply nor a not-found answer can be read, and there
is no adapter.

## Links

The header box's address opens one shipment, but it fails like the form, so the catalog sends people
to the tracking page.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
