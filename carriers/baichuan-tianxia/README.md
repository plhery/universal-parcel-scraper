# BCTX

Tracks orders of BCTX (百川天下, 广州百川天下国际货运代理有限公司), a Guangzhou forwarder of sea and air freight,
customs clearance, warehousing and delivery. The 轨迹查询 page of www.bctxtr.com posts its numbers to the company's
own lookup on the same host.

## How it works

1. `direct`: one form POST of `number=<number>` to `/index/tracking.html`, as the page sends it, which answers JSON.
   A number it holds gets `code` 200 and an entry in `data.order_track` with its rows, each a time and a wording; a
   number it does not hold gets `code` 400 with `未查询到相关订单`, the only not-found.
2. `retry`: the same request once more after it fails to reach the site or hangs.

The lookup needs no session, cookie or account. Recognition asks the same lookup.

## Notes

- The lookup finds an order by its order, waybill or customer number, as the page matches them. The adapter reads
  an entry only when it is the one entry whose order, waybill or customer number is the whole number asked; any
  other answer is indeterminate. Short guesses get the no-order answer, so the lookup matches whole numbers.
- Other `code` 400 answers, such as `请输入单号` for an empty box, are not not-found.
- The rows carry free wordings and no status code, so the carrier holds no wording map; the shared wording rules
  stage the rows they recognise, and a row they do not leaves the shipment unstaged.
- Rows keep their wall clock: the lookup writes no zone, and the steps happen at both ends of the line.

## Limitations

- No place, delivery estimate, weight, service name or delivery partner.

## Numbers

No public page shows a BCTX number, so there is no rule and the corpus holds no sample. The found reply is a
synthetic one in the lookup's layout. Detection never offers the carrier: parcels reach it by an explicit carrier
or a universal provider's carrier name.

## Links

The tracking page takes numbers only from its box and keeps none in its address, so a link opens the empty page.

## Testing

Set `BAICHUAN_TIANXIA_TRACKING_NUMBER` (and `BAICHUAN_TIANXIA_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/baichuan-tianxia`.
