# Sharf

Sharf parcels are tracked on its own tracker.

Sharf, formerly Scharff, is a Peruvian logistics company founded in 1985. It runs domestic courier
delivery with parcel points, warehousing and customs clearance from Lima.

## Numbers

Its tracker takes codes of up to fourteen characters. No public page shows a Sharf number, so there
is no rule; the adapter takes 4 to 14 letters, digits and inner hyphens with a digit. The page reads a
code opening with INV as an event invitation, not a guide, and the adapter refuses one.

## How it works

The tracking page posts `{"guide": <number>}` to `saio.holascharff.com/api2/tracking/consultGuide`
without a session or CAPTCHA; the adapter posts the same. The reply holds the order with its guide
number and creation time, the workflow states as codes with a date and an hour, and an incident list
of worded rows. A lookup that fails to reach the tracker or hangs gets one more try.

- HTTP 404 with "No se encontró el pedido" is not found.
- An order without a creation time or a row has no history.
- A reply for another guide or a refusal is inconclusive. HTTP 429 is a rate limit, a firewall's
  check a challenge, and a redirect, another 404 or another status an unavailable tracker.

## Notes

- The workflow states carry codes only. The adapter words them, stages them and records them in
  `statuses.json` as the tracking page's script reads them. EAG is the drop-off at the origin Punto
  Sharf until the parcel moves, and its arrival at the destination Punto Sharf after, as the script
  places it.
- Incident rows are read by the phrases the script looks for, and keep only the phrase: what follows
  can name who received the parcel. The page shows no other row, and the adapter reads none.
- Like the page, the adapter shows the order's creation as its first row.
- Rows carry a date and an hour without a zone, kept as wall clocks.
- The delivery estimate's format is unknown, so it is named in `unread_estimates` rather than read.
- The order's ends give the sender's name, the recipient's name and address, or the Punto Sharf the
  parcel is collected at, that of a second attempt first. The sender's address, a Punto Sharf's
  hours, the motives and the delivery photos are not read.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's
  script reads, and no rule offers Sharf.

## Links

`envia.holasharf.com/tracking/<number>` opens one shipment, and the library reads the number from
that address.

## Testing

Set `SHARF_TRACKING_NUMBER` outside the repository for a found guide and run
`npm run test:carriers:live -- carriers/sharf`. The not-found check asks an invented guide, or
`SHARF_UNKNOWN_NUMBER` when set.
