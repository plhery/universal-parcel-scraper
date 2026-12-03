# CRC Post

CRC Post items are tracked on its own tracker.

CRC Post (CRC Post S.r.l., brand CRCPOST) is a private postal operator in Naples. It delivers
registered letters, judicial acts and traffic fines under a special licence, and parcels, through
its CRC Point branches in Campania. Its site is crcpost.it.

## Numbers

Its terms describe the barcode as letters and digits that identify one envelope. No public page
shows one or its layout, so there is no rule.

## How it works

The tracking form on the home page asks a Netlify function,
`tranquil-baklava-b3e8b0.netlify.app/.netlify/functions/tracking?barcode=`, without a session or
CAPTCHA. The adapter asks it the same way and reads the item's one outcome: its wording, its date and
its town and province, and the date the item was sent. A lookup that fails to reach the tracker or
hangs gets one more try.

- `found` false with the barcode back is a barcode the tracker does not hold: not found. The page
  words it "Spedizione non trovata".
- An item with no outcome and no dispatch date has no history yet.
- `found` false with an error, or a reply for another barcode, is inconclusive. HTTP 400 with
  "Barcode non valido" is a code the tracker refuses, HTTP 429 a rate limit, and another HTTP answer
  an unavailable tracker.

## Notes

- The tracker gives one outcome, not a history. The shared wording rules stage it; the dispatch date
  becomes an acceptance.
- The page shows the dates as they come. A date without an offset is kept as a wall clock, or as a
  day alone. An outcome without a date is the current state without a clock.
- The branch and the address in the reply are dropped.
- No public barcode is known, so the found reply is synthetic, in the layout the home page's script
  reads, and no rule offers CRC Post.

## Links

The home page takes the barcode in its form, so no address opens one item.

## Testing

Set `CRC_POST_TRACKING_NUMBER` outside the repository for a known item and run
`npm run test:carriers:live -- carriers/crc-post`. The not-found check asks an invented barcode, or
`CRC_POST_UNKNOWN_NUMBER` when set.
