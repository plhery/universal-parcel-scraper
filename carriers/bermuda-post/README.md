# Bermuda Post Office

Bermuda Post Office parcels use enabled universal providers. There is no dedicated adapter.

Bermuda Post Office is the post of Bermuda. Its site is bermudapost.bm.

## Numbers

Its items carry UPU S10 numbers ending `BM`, which postal detection reads. No public page shows one,
so there is no rule of its own.

## Why there is no adapter

Its Track your item form sends the number by GET, as `trackNumber`, to its own track-your-item page, which renders the item's events. That is a lead for an adapter; no public page shows a number to build or check it against.

## Links

Its track-your-item page reads the number from `trackNumber`. No public number confirms that page, so the catalog links none.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
