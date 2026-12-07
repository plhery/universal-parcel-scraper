# Viet An Express

Viet An Express parcels use enabled universal providers. There is no dedicated adapter.

Viet An Express (Việt An Express) sends parcels from Ho Chi Minh City and Hanoi to the United
States, Australia, the United Kingdom, the European Union and Asia. Its site is
vietanexpress.com.

## Numbers

Its own numbers are seven digits, given in sequence, so there is no rule.

## Why there is no adapter

No adapter reads the tracking page yet. The page is rendered on the server. A known air waybill
gets Viet An's own rows followed by the destination courier's rows. An unknown number gets a
single placeholder line, "Shipment information received", in a result block marked
`data-trk-status="not_found"`, so that line is no shipment.

## Links

Tracking links carry the number as `tracking_num` on the tracking page.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
