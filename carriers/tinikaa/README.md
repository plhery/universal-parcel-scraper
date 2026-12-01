# Tinikaa

Tinikaa parcels use enabled universal providers. There is no dedicated adapter.

Tinikaa is a Zambian marketplace whose Pick & Drop service delivers its orders and other parcels. It
is on ZICTA's [list of licensed postal and courier
operators](https://www.zicta.zm/media/publications).

## Numbers

The tracker takes a Pick & Drop reference or an order number. No public page shows either; the
form's examples are placeholders, so there is no rule.

## Why there is no adapter

The tracking page is a GET form whose results the server renders. With no public reference, what it
shows for a delivery is unknown.

## Links

`tinikaa.com/track?ref=<reference>` opens one delivery.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
