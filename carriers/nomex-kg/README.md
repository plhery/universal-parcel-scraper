# Nomex

Nomex parcels use enabled universal providers. There is no dedicated adapter.

Nomex is a courier in Bishkek, Kyrgyzstan.

## Numbers

No public page shows a Nomex number, so there is no rule.

## Why there is no adapter

Its tracker is a widget of the iShip courier platform, which asks
`c36.iship.ru/api.php?method=trackstate&invoice=<number>` as JSONP. When the widget finds nothing,
the page asks `api.nomex.ibm.kg/17track_status/kg/` with a token it ships, which answers an unknown
number with HTTP 404. No public number is known to check its tracker's replies against.

## Links

`nomex.kg/?iShip_Invoice=<number>` looks one number up, and the library reads the number from that
address.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
