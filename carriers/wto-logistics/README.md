# WTO Logistics

WTO Logistics (華信物流, WAGON) ships parcels from its warehouse in Taiwan across the strait to
Pingtan, where they clear customs and go on with China Post. Tracked through the waybill page on
its site.

## How it works

1. `direct`: a POST of `f-orderno={number}` to
   `http://www.wto-logistics.com.cn/Kuaidi/QueryTrackWithLatLng`, the request the waybill page's
   map sends. It needs no session or credentials. The site answers over HTTP only.
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets half
   of the budget, so the retry fits in the rest.

- Every row must name the whole requested waybill; a row for another one is a schema error. An
  empty array is not found. A block page, a refusal, a rate limit or a redirect is never not found.

## Notes

- Each row carries an epoch instant. The page's text list shows the same rows on Beijing time.
- The rows include China Post's scans on the mainland, some twice in different words; only exact
  repeats are dropped. The postman's name and phone after a scan's wording are
  left out of it and become the courier's fields, and the agreed box a parcel was left in (协议信箱)
  is its delivery note.
- Every row names the China Post number the parcel travels under, which becomes the delivery
  tracking number. No adapter here takes China Post's domestic numbers of that shape, so the
  delivery carrier stays unnamed.
- The lookup also answers the bare China Post number and other references, so the adapter takes
  only CHNWTO waybills.

## Limitations

- No estimate, weight or proof of delivery.

## Numbers

Waybills are CHNWTO and the parcel's thirteen-digit China Post number. The sample and its source
are in [`numbers.json`](numbers.json).

## Testing

`npm run test:carriers:live -- carriers/wto-logistics`, with `WTO_LOGISTICS_TRACKING_NUMBER` and
optionally `WTO_LOGISTICS_UNKNOWN_NUMBER` set outside the repository.
