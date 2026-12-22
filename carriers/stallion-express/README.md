# Stallion Express

Stallion Express ships Canadian online sellers' parcels and hands them to partner carriers such
as Intelcom, USPS and PostNL for delivery. Tracked through its tracking page, in a browser.

## How it works

`trawl`: the browser service opens `stallion.ca/track/?tracking={number}`, which looks its
parameter up at once. The page takes a Cloudflare Turnstile token, without a click as a rule, and
posts it with the number to `stallion.ca/api/tracking`, which refuses a request without one. That
reply comes compressed and the browser service leaves such a body unread, so the adapter takes
the lookup's HTTP status from it and the shipment from the page: its status, details and scans.

- The page shows the number the partner tracks the shipment under in place of Stallion's code. An
  SE number counts only when it is the one shown. A ten-character code shown with a partner's link
  is another shipment's partner number, which is inconclusive. Partner numbers are invalid
  without a request; they stay with their carriers.
- The lookup's JSON 404 with the page's "No matching shipment found" is the unknown-number
  answer. A page that never sent its lookup, and a 401 or 403, are a challenge, a 429 a rate limit.
- Older shipments keep their last status and no scan, which is a summary without a history.
- Recognition opens the same page, in the browser phase only. `stallion-express-1` and
  `stallion-express-2` offer Stallion Express, so preflight can ask this adapter.

## Notes

- The delivering partner is the one whose tracker Stallion links to, unless Stallion names
  another carrier beside the link. Its number is the delivery tracking number when it differs
  from the one asked: the SE number for Intelcom, the partner's own number otherwise.
- Stallion's own scans ("Label created", "Received at …", "In-transit from …") carry true UTC
  stamps. The scans it relays from Intelcom are Intelcom's UTC clock read as Toronto time, so
  they are put back by Toronto's offset. Other partners' scans are kept as stamped.
- A receipt at a Stallion depot after the parcel has moved on is in transit, not its acceptance.
  A partner's label announcement after Stallion took the parcel is no step back. An undated
  announcement row is dropped.
- Only the country of the ship-to place is read, as the destination country. The town and the
  province are not.

## Numbers

Stallion's own shipment codes are ten characters: six digits that read as the shipping date,
year first, and four letters and digits. Its labels for Intelcom print the code behind `SE`.
`stallion-express-1` and `stallion-express-2` suggest Stallion Express at low confidence when
the six digits form a date and the four hold a letter; with four digits the code would be ten
digits, a shape many carriers share. Intelcom's tracker knows the `SE` form as well, so
Intelcom's rule offers it there after Stallion Express. The adapter takes both forms with any
four letters or digits.

## Links

Stallion's tracking page at `stallion.ca/track/` reads the number from its `tracking` parameter
and looks it up at once, so `stallion.ca/track/?tracking={number}` opens one shipment. Archived
lookups used the same parameter on the former `stallionexpress.ca`, and the shipping app opened
one at `ship.stallionexpress.ca/track/{number}`.

## Limitations

- No delivery estimate, weight, sender or recipient. The proof of delivery asks for the
  delivery postcode and is not read.
- Partner clocks other than Intelcom's are kept as Stallion stamps them.
- A shipment known by its partner number only is not tracked here; its partner's adapter reads it.

## Testing

`TRAWL_URL=... STALLION_EXPRESS_TRACKING_NUMBER=... STALLION_EXPRESS_UNKNOWN_NUMBER=... npm run test:carriers:live -- carriers/stallion-express`
