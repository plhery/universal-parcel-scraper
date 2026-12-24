# Pack-Man

Pack-Man is a courier for the Attica basin. Its site, pack-man.gr, now leads to ASAP Couriers, whose tracker holds
its vouchers, so the adapter reads them through [ASAP Couriers' lookup](../asap-couriers/README.md).

## How it works

1. `direct`: ASAP Couriers' tracking page for the voucher, then the events of the shipment its card names, as
   [ASAP Couriers](../asap-couriers/README.md#how-it-works) describes. The steps are recorded as Pack-Man's.
2. `retry`: one more lookup when the first fails to reach the tracker or hangs, inside the budget.

- Recognition makes the same lookup.

## Notes

- The `pack-man` id stays for detection, display, links and stored parcels; merging it into `asap-couriers` would be
  a data migration with no gain for the reader. `statuses.json` repeats ASAP Couriers' vocabulary; keep the two in
  step.
- The tracker finds a voucher only with its hyphen, and normalized numbers drop it, so the adapter puts it back after
  the letter.
- Pack-Man's former search page and share link lead to ASAP Couriers' home page. Its former voucher search on
  `courier.pack-man.gr` still answers with Pack-Man's own history, the collection and invoicing included, on Athens'
  clock to the minute. The adapter asks the tracker pack-man.gr leads to, where the parcel's events carry seconds and
  their UTC clock.

## Limitations

- No location, delivery estimate, weight, service or sender. The cash on delivery is not kept.

## Numbers

Pack-Man's former search page gave an example voucher of a letter, a hyphen and eight digits, and ASAP Couriers'
tracker shows it delivered; a lookup archived from its former voucher search shows another in that layout. The
adapter takes a letter and eight digits, with or without the hyphen. Without the hyphen, that is also the shape of
other carriers' numbers, so no rule claims it. The samples and their sources are in [`numbers.json`](numbers.json).

## Links

ASAP Couriers' `asapcouriers.gr/tracking?number={number}` opens a parcel; that address is ASAP Couriers' link. The
former `pack-man.gr/anazitisi-apostolis.html?code={number}`, `pack-man.gr/t/{number}` and the voucher search on
`courier.pack-man.gr`, which read the number from `r18p01`, are read as Pack-Man's links.

## Testing

`npm run test:carriers:live -- carriers/pack-man`, with `PACK_MAN_TRACKING_NUMBER` and optionally
`PACK_MAN_UNKNOWN_NUMBER` set outside the repository.
