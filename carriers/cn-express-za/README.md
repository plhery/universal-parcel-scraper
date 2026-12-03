# CN Express

CN Express parcels use enabled universal providers. There is no dedicated adapter.

CN Express is a cross-border express service from China to South Africa, run by a logistics company
in Shanghai. It carries online orders, Temu's among them, to South African buyers.

## Numbers

Its tracker's example is CN and thirteen digits. No public page shows a CN Express number, so there
is no rule.

## Why there is no adapter

No public number is known to check its tracker's replies against. The tracking page posts
`order_no` as JSON to `portal.cnexpressintl.com/api/Official_Website/getShipTrail`, without a
session. The reply repeats the number, gives a partner's `transfer_no` and lists the scans in
`trailList`, each with its wall clock and UTC offset.

## Links

`cnexpressintl.com/service_support/track?order_no=<number>` looks one number up, and the library
reads the number from that address.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
