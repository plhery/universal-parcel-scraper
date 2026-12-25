# Pos Malaysia

Tracks Pos Malaysia and Pos Laju items through the anonymous API used by the official tracking app.

Besides MYPM barcodes and MY postal items, it takes Pos Laju consignments, three letters, nine digits and MY, whose ninth digit is the S10 check digit of the eight before it, and inbound postal items under their origin's S10 number, which the tracker follows to delivery in Malaysia. Detection names Pos Malaysia only when that check digit holds; the adapter still accepts a consignment whose digit fails.

## How it works

One bounded JSON request supplies the number and a fresh request identifier. No browser, account or cookie is needed. The response must contain exactly one matching consignment.

## Notes

Null or empty history is inconclusive: unavailable history does not prove shipment absence. Error rows and malformed scans cannot silently expose an older scan as current.

The delivered summary is authoritative. If the latest scan does not establish delivery, an undated summary snapshot preserves that evidence without borrowing an older scan's time. A scan is staged by its summary, without the office a domestic one ends with, or else by its short label. The page shows both, and the adapter keeps the label, except where one label covers several steps: "Transfer in progress" is said of a parcel on its way to the destination country and of one that arrived there. Such a scan keeps its summary. The return scan of an item sent back to its sender reads as returned. Unknown scan summaries remain visible without an inferred stage. An office reading "In Transit" is a status, not a place, and is dropped.

Offsetless clocks receive Malaysian time only when both route countries explicitly identify a domestic Malaysian journey. International or unlocated scans keep their clock as a wall clock (`local_time`), since a relayed scan can be on another country's clock; invalid dates remain provider text. The sorting of an item sent abroad comes twice, as `TN001` on UTC's clock and as `01` on Malaysia's: it is told once, on Malaysia's. The source supplies current scans first; that order is preserved whenever any clock is unresolved.

The recipient's country, when the item names it, is the destination.

## Limitations

The adapter retains a bounded history, with facility names and a scan's reason in brackets, and the recipient's postcode, city and state. It excludes the sender, phone numbers and proof-of-delivery material. It returns no ETA. An international scan names no zone, so a consumer dates it on a deduced clock (`dateLocalClocks`).

## Testing

Run `npm run test:carriers:live -- carriers/pos-malaysia`. Set `POS_MALAYSIA_TRACKING_NUMBER` for available history or `POS_MALAYSIA_DELIVERED_TRACKING_NUMBER` for a delivered item. Supply parcel inputs outside the repository.
