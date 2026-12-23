# Horche Global

Horche Global (寰驰國際快運有限公司) is a Hong Kong forwarder running international express, air
and sea freight and lines between mainland China and Hong Kong. Its site is www.horche-global.com.

## How it works

The site runs JETSPEED's tracker, and the adapter is JETSPEED's
([`../jetspeed/adapter.ts`](../jetspeed/adapter.ts)) with Horche Global's address and clock:

1. `direct`: one GET of `/search_kuai_di/search/orderid/<number>`, the page the site's search
   opens. The server renders the order's rows, newest first, and names the number it answered
   for, which must be the whole number asked. The site's notice that no order was found
   (`未查询到对应订单`) is the only not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup.

## Notes

- The rows are JETSPEED's, word for word, and JETSPEED's map reads them. A place in brackets, a
  hub or a country's code, is the row's place.
- The rows state no zone. They are dated on the tracker's clock in Hong Kong, wherever the scan
  was, as 17TRACK dates them. They follow a plan, as on JETSPEED's tracker, so a row dated after
  the lookup waits until it is due, and the delivery round and the delivery stay steps written
  ahead whatever their clocks.
- The orders page asks `/search_kuai_di/searchjson/orderid/<number>` for the same rows as JSON,
  which also names the delivery carrier and its number but not the number asked. The adapter reads
  the page, which names it.
- The country of the airport the parcel lands at, or of the warehouse there, is the destination, as in
  JETSPEED's reader.

## Limitations

- No delivery estimate, weight, sender or recipient.

## Numbers

Horche Global's numbers have HRC and twelve digits, the shape of the example on its tracking page.
17TRACK filed the parcel the app tracked in that shape under Horche Global, whose tracker holds it,
and no other carrier writes HRC, so a high rule names Horche Global. The example is not a parcel,
so the corpus also holds a synthetic number.

## Links

The tracker's address carries the number in its path, and is read as a link.

## Testing

Set `HORCHE_GLOBAL_TRACKING_NUMBER` (and `HORCHE_GLOBAL_UNKNOWN_NUMBER` for another not-found
answer than the site's example) outside the repository and run
`npm run test:carriers:live -- carriers/horche-global`.
