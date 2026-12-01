# Standard Cargo Express

Standard Cargo Express parcels use enabled universal providers. There is no dedicated adapter.

Standard Cargo Express of Nairobi ships cargo to Kenya from its warehouses in Guangzhou and Dubai.
It is on the Communications Authority of Kenya's register of licensed postal and courier operators.

## Numbers

No public page shows a whole number or its layout, so there is no rule.

## Why there is no adapter

The tracker at `standardcargoexpress.co.ke/t2/tracking.aspx` is the ASP.NET page that
[Holden Logistics](../holden-logistics/README.md) runs, on the same server; the two sites also give
the same postal address and WhatsApp number. It takes up to 25 consignment or reference numbers
through a form postback. With no public number to check its replies against, there is no adapter.

## Links

The tracker takes numbers only through its form, so no address opens one shipment.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
