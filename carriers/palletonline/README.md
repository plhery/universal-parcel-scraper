# PalletOnline

PalletOnline parcels use enabled universal providers. There is no dedicated adapter.

PalletOnline, a division of Browns Distribution Services of Stoke-on-Trent, books pallets online
and moves them on the Palletline network from its own depot.

## Numbers

Its help page says an order ID is a letter for the service followed by digits. A letter and
eight digits is also DTDC's waybill shape, so there is no rule.

## Why there is no adapter

Its tracker sends an order ID on to the order's page, which lists the scans without a login or
CAPTCHA. An adapter can follow.

## Links

`palletonline.co.uk/track?tn=<order ID>` opens one order, and the library reads the order ID
from `tn`.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
