# Platinum Courier Services

Platinum Courier Services parcels use enabled universal providers. There is no dedicated adapter.

Platinum Courier Services, of Platinum Motors and Courier Services at Lusaka's Intercity Bus
Terminus, carries parcels between its offices, where recipients collect them. It is on ZICTA's [list
of licensed postal and courier operators](https://www.zicta.zm/media/publications).

## Numbers

No public page shows one of its tracking codes. The form's example is a placeholder, so there is no
rule.

## Why there is no adapter

The tracking page asks `api.platinumcourier.co.zm/api/v1/parcels/track/<code>` for JSON without
credentials and shows the parcel's steps, from received at the sender's office to collected. With no
public code to check its replies against, there is no adapter; that service is the lead for one.

## Links

`platinumcourier.co.zm/tracking?code=<code>` opens one parcel.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
