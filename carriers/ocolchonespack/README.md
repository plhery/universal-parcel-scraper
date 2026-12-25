# Ocolchonespack

Ocolchonespack guides are tracked on its own tracker.

Ocolchonespack (Logística OcoPack) is the parcel service of Oco Mayoristas México, S.A. de C.V., a
mattress wholesaler in Guadalupe, Zacatecas. It delivers with its own fleet and partner carriers,
and its public tracker finds a shipment by guide or by sale reference.

## Numbers

No public page shows an Ocolchonespack guide, so there is no rule. The adapter takes 6 to 40
letters, digits and hyphens with a digit.

## How it works

The guide page posts the guide as `guia` to `ocolchonespack.com/server-side/get-data-guia.php`
without a session or CAPTCHA. The adapter posts it the same way and reads the status rows (wording,
place, time) and the comments (text, time). A lookup that fails to reach the tracker or hangs gets
one more try.

- Status 204, "Ningún registro encontrado", is a guide the tracker does not hold: not found.
- A found guide without status rows or comments has no history yet.
- Another status (a warning, an error, an expired session), or a reply for another guide, is
  inconclusive. HTTP 429 is a rate limit, a Cloudflare check page a challenge, and another HTTP
  answer an unavailable tracker.

The home page's search asks `server-side/venta.php` for a sale reference first. A sale reference is
the shopper's order, not a guide, and the adapter does not ask for it.

## Notes

- The parcel's stage is its latest status: the page's four statuses map in `statuses.json`, and
  other wording goes to the shared rules. Comments are notes under a status and set no stage.
- A comment is placed where the status before it was, as the page shows it. A comment made while
  the guide waits for pickup is cut to its first 34 characters, as the page cuts it.
- A row's time without an offset is kept as a wall clock, as the page shows it.
- The delivering company comes as a key without its name, and the delivery window is the page's own
  count from the transit date. Neither is read, nor is the sale's reference.
- No public guide is known, so the found reply is synthetic, in the layout the guide page's script
  reads, and no rule offers Ocolchonespack.

## Links

The tracker opens a guide at `guia.php?<guide>`, with the guide as the whole query.

## Testing

Set `OCOLCHONESPACK_TRACKING_NUMBER` outside the repository for a found guide and run
`npm run test:carriers:live -- carriers/ocolchonespack`. The not-found check asks an invented
guide, or `OCOLCHONESPACK_UNKNOWN_NUMBER` when set.
