# Reliable Logistics

Reliable Logistics parcels are tracked on its own tracker, ShipEzee.

Reliable Logistics, in Mississauga, Ontario, ships parcels for online shops through a network of partner
carriers, and clears customs and runs fulfilment for them. Its shipping system, ShipEzee, has a public tracker.

## Numbers

No public page shows a Reliable Logistics number, so there is no rule. The adapter takes 6 to 40 letters and
digits, with a digit.

## How it works

The adapter opens `https://shipezee.com/custtracking?tracknbr=<number>` without a session or CAPTCHA, as the
tracker's links do. The server renders the answer into the page, in the markup the page's script
(`tracking_v2.js`) reads: the shipment's dates on the `#trackv2` block and its events in `#tv2timeline`, each
with a code, a time, a city and province, and its words. A lookup that fails to reach the tracker or hangs gets
one more try.

- A warning that it cannot locate the shipment, naming the number, is not found.
- A shipment block without events has no history yet.
- A page whose search box or warning names another number, or the tracker's landing page, is inconclusive.
  HTTP 429 is a rate limit, and another HTTP answer or a block page an unavailable tracker.

## Notes

- Events are staged by their codes, which the page gives as numbers or by name; the script lists both. A
  correction of the shipment's details moves nothing. A code the script does not list is staged by its words.
- The block's delivery date marks the shipment delivered, as the page shows it. Its estimate is read as a day.
- An event's time without an offset is kept as a wall clock, as the page shows it. The event's province names
  the zone only loosely, so none is deduced.
- The consignee's city on the block is the recipient's address, unless an event names it. The shipper's and
  the terminal's cities are not read.
- No public number is known, so the found page is synthetic, in the markup the page's script reads, and no
  rule offers Reliable Logistics.

## Links

The tracker opens the number from its `tracknbr` parameter.

## Testing

Set `RELIABLE_LOGISTICS_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/reliable-logistics`. The not-found check asks an invented number, or
`RELIABLE_LOGISTICS_UNKNOWN_NUMBER` when set.
