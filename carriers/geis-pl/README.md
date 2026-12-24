# Geis PL

Geis PL consignments are tracked on its own tracker.

Geis PL, from Stryków, carries pallets, general cargo and parcels across Poland and abroad for the Geis group. The
Czech and Slovak Geis entry asks only those countries' tracker.

## Numbers

No public page shows one of its numbers, so there is no rule. The adapter takes 6 to 30 letters and digits.

## How it works

geis.pl runs the Geis Group's site. The adapter asks its English page,
`www.geis.pl/en/detail-of-cargo?packNumber=<number>`, with one GET and no session, cookie or form token, and reads
it with the [Geis](../geis/README.md) parser: a heading naming the number, then rows of date, time, country, place
and a status number with its words, staged by the Geis Group's status numbers. A lookup that fails to reach the
tracker or hangs gets one more try.

- The notice "The shipment no. … was not found or was not handed over for transportation", naming the whole
  number, is not found. The Polish page words it "Przesyłka nr … nie została odnaleziona".
- A heading for the number without rows has no history yet.
- A page for another number is unreadable, and a page without either heading is inconclusive. HTTP 429 is a rate
  limit, the site firewall's HTTP 466 a challenge, and a redirect or a missing page an unavailable tracker.

## Notes

- The tracker also shows Geis CZ consignments. The found fixture is the page for ParcelPanel's Geis CZ sample, kept
  in `numbers.json` for its scope, not as a Geis PL number.
- Scan clocks follow the Geis parser: an offset is kept only where it is the one the row's country keeps, else the
  row keeps its wall clock.
- The summary's "Delivered to" row, who took delivery, is the signatory, and its category the service. The progress
  rail, the pieces and their references are not read.

## Links

`geis.pl/pl/sledzenie-przesylki?packNumber=<number>` opens one consignment.

## Testing

Set `GEIS_PL_TRACKING_NUMBER` outside the repository for a found consignment and run
`npm run test:carriers:live -- carriers/geis-pl`. The not-found check asks an invented number, or
`GEIS_PL_UNKNOWN_NUMBER` when set.
