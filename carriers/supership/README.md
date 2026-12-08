# SuperShip

SuperShip shipments use enabled universal providers. There is no dedicated adapter.

SuperShip delivers online shops' orders across Vietnam from Ho Chi Minh City. It is on Vietnam's list of licensed postal enterprises.

## Numbers

Its developer documentation's example order is the only public number its tracker has shown, too
few for a rule.

## Why there is no adapter

The tracker asks `POST https://api.mysupership.vn/v1/partner/orders/tracking` for each lookup, with a reCAPTCHA
checkbox answer in its `x-value` header. The reply carries a session, but the next lookup still needs a new
answer, so an adapter would need a browser for every lookup.

## Links

`tracking.supership.vn/?code=<number>` opens one shipment; the site's own search box links there.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
