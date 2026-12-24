# ATC Express

ATC Express parcels are tracked on its own tracker.

ATC Express, ООО «ТРАНС АТЛАНТИК» of Moscow, carries samples and documents by air from China to
any Russian town: it collects them or takes them in at its warehouse in China, clears them through
customs in Moscow and has a courier deliver them.

## Numbers

Its tracker takes a tracking number or an order number. No public page shows one, so there is no
rule.

## How it works

The search page at `atc.express/search/{number}` asks `atc.express/api/tracking/find/{number}`, without a
session or CAPTCHA, for the order: its order and tracking numbers, its status, and the route's scans with
their time, place, code and wording in Russian and English. The adapter asks the same address and reads the
order only when it carries the number asked for, as its tracking or order number. A lookup that fails to
reach the tracker or hangs gets one more try.

- HTTP 404 with `status` `NOT_FOUND` is a number the tracker does not hold: not found. The page words it
  "Трек-номер … не найден".
- An order without scans has no history yet.
- An order for another number, or HTTP 403, is inconclusive. HTTP 429 is a rate limit, and another HTTP
  answer, a 404 without the tracker's reply or a login wall included, an unavailable tracker.

## Notes

- A scan's Russian wording is kept, else its English one, else its code; the shared wording rules stage
  it, and the code is kept beside the wording. The order's status sets the current stage when it says
  delivered (`ARCHIVE`, "Заказ доставлен") or asks for a duty, documents or a payment, which hold the
  order at customs.
- The shop, the delivery address and the goods' total weight, which the page gives in grams, are read. The
  goods, their price and the order date are dropped.
- A scan's time without an offset is kept as a wall clock, as the page shows it.
- No public number is known, so the found reply is synthetic, in the layout the search page's order card
  reads, and no rule offers ATC Express.

## Links

`atc.express/search/<number>` opens one shipment, and the library reads the number from that
address.

## Testing

Set `ATC_EXPRESS_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/atc-express`. The not-found check asks an invented number, or
`ATC_EXPRESS_UNKNOWN_NUMBER` when set.
