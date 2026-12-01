# ParcelGrid

ParcelGrid parcels use enabled universal providers. There is no dedicated adapter.

ParcelGrid is the courier of Escrow Courier Networks Limited. It takes parcels at drop-off branches
in Nairobi's CBD to pickup points upcountry, next day, with payment on delivery. It is on
the Communications Authority of Kenya's register of licensed postal and courier operators.

## Numbers

The tracker accepts two to six letters, `#` and four to eight digits, and refuses a number
without its `#`. No public page shows one, so there is no rule.

## Why there is no adapter

The tracking page asks `/api/track?tracking=<number>`. With no public number to check its replies
against, there is no adapter.

## Links

`escrowcourier.com/track?tracking=<number>` opens one parcel, with the `#` encoded as `%23`.
The www host answers 404.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
