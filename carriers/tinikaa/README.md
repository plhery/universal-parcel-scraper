# Tinikaa

Tinikaa is a Zambian marketplace whose Pick & Drop service delivers its orders and other parcels. It
is on ZICTA's [list of licensed postal and courier
operators](https://www.zicta.zm/media/publications).

## How it works

The tracking page is a React Router route, `/track/{reference}`, which the form at `/track?ref=`
redirects to. Its `.data` address returns the route's loader data as a turbo-stream.

1. `direct`: `GET https://tinikaa.com/track/{reference}.data`. No session, token or account.
2. `retry`: one more read after a network failure or a timeout. The first gets half of the budget.

- The loader echoes the reference and gives an `outcome`. `found` carries the delivery: its status
  code and label, the service, the city, when it was booked and last updated, and `steps`, each
  status reached with its label and instant. The adapter checks that the echo and the delivery are
  the reference asked.
- `not-found`, with HTTP 404, is not found. `busy`, the page's answer to too many lookups from one
  connection, and HTTP 429 are rate limits; a 404 without the route's stream, a redirect or a server
  error is an unavailable tracker, and a stream without the route's data a schema failure.

## Numbers

The adapter takes Pick & Drop references, TIN-PD- and eight letters or digits without O, I, L, 0 or 1,
the shape the page's script checks. The library hands numbers over without hyphens, and the adapter
puts them back. Shop order numbers are known only from the form's placeholder, and an order from
several shops lists one delivery per shop, so the adapter does not take them. No public page shows a
reference, so there is no rule.

## Notes

- Statuses are the codes the page's script knows, staged by the adapter's map, with the page's own
  label where it replaces the server's.
- The page never shows names, telephones or addresses. The notes beside steps are free text and are
  left out, as are the service and the city, which the result has no place for.
- No public reference is known, so the delivery reply is checked against synthetic replies in the
  shape the page's script reads.

## Links

`tinikaa.com/track?ref=<reference>` opens one delivery.

## Testing

Set `TINIKAA_TRACKING_NUMBER` and `TINIKAA_UNKNOWN_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/tinikaa`.
