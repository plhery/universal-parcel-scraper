# Rolling Cargo

Rolling Cargo parcels use enabled universal providers. There is no dedicated adapter.

Rolling Cargo of Nairobi ships air and sea cargo to Kenya through its offices in Mombasa, China,
Dubai, London and other countries. It is on the Communications Authority of Kenya's register of
licensed postal and courier operators.

## Numbers

No public page shows a whole waybill. The form's example is a placeholder, so there is no rule.

## Why there is no adapter

The tracker at `www.rollingcargo.co.ke/tracking` asks `/api/tracking?waybill=<number>` and
shows the reply in place. With no public waybill to check its replies against, there is no
adapter.

## Links

The page reads no waybill from its address: the `trackingNumber` parameter its structured data
names is ignored. So no address opens one shipment.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
