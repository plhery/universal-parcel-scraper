# ColliCare

ColliCare shipments are tracked on its own tracker.

ColliCare Logistics is a Norwegian road freight and parcel carrier with a network across Norway,
Sweden, Denmark and Finland. Its site is collicare.no.

## Numbers

It numbers shipments with seventeen-digit GS1 shipment numbers and packages with SSCCs, layouts
many carriers share, so there is no rule.

## How it works

The tracking page asks `ttapiv1.collicare.com/collicare-tnt/v1beta1/public-search` for the number with
the key it gives every visitor, without a session or CAPTCHA. The adapter asks the same, in English,
and reads the order whose shipment number, or one of whose package numbers, is the whole number: a
shipment's steps, or a package's own steps when the number is a package's, and the shipment's delivery
window and weight. A lookup that fails to reach the tracker or hangs gets one more try.

- An empty search is a number the tracker does not hold: not found. An empty search that says one of
  its systems did not answer is inconclusive.
- A shipment without steps has no history yet.
- Orders that do not carry the whole number, as the search also matches references, are inconclusive.
  HTTP 429 is a rate limit, and another HTTP answer, a refused key included, an unavailable tracker.

## Notes

- Steps carry codes; `statuses.json` records those the tracker translates and their stages. A step of
  code `unknown` keeps the tracker's Norwegian wording and is staged by its wording when it can be.
- A step's time is an instant, which the page shows on the visitor's clock. One without an offset
  would be kept as a wall clock.
- As the page does, a shipment of several packages whose newest step is a delivery is on its way until
  every package is delivered, and its status names how many are.
- The sender, the recipient and their address are read, and once delivered who signed and the note and
  comment the page shows beside the name. A package's size is read when its sides give the volume stated
  with them. References, the signature and the steps' coordinates are left out.
- No number the tracker holds is public, so the found reply is synthetic, in the layout of the
  search's reply.

## Links

The tracker opens a number from `#/s/{number}` in its address, the form it moves to, or from an `s`
parameter after `#/`.

## Testing

Set `COLLICARE_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/collicare`. The not-found check asks an invented number, or
`COLLICARE_UNKNOWN_NUMBER` when set.
