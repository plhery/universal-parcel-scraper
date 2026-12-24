# Suto Logistics

Suto Logistics (速通物流), run by Jiangsu Sutong Logistics in Wuxi, carries less-than-truckload
and express freight across China through franchised outlets. Its site is sut56.com.

## Numbers

Its waybills are thirteen digits on the public samples, in 8000 and 6500 series; a piece of a
consignment adds four digits. Other carriers share these plain numeric shapes, so detection has no
rule for them.

## Retrieval

The adapter asks the query page, `www.sut56.com/service-query?no=<waybill>`, which draws its
answer on the server without a session. The page echoes the number in its form, which the adapter
checks, then gives the rows newest first: a China wall clock and a sentence naming the branch or hub.
未查到信息 is its answer for a number it does not hold. The site sends its certificate without
Sectigo's DV R36 intermediate, which Node does not fetch itself, so the adapter's requests trust that
intermediate.

The adapter keeps each row's sentence and the first place it names, and stages the rows by their
scan words (`statuses.json`); the shared wording rules come first, so a return signed for at the
sender's branch stays a return. It takes the signatory, and any clause naming a courier or a
phone, out of the row; the signatory and the courier of the round are result fields. A delivery
signed for with a picture (图片签收) names nobody.

## Links

Tracking links carry the number as `no` on the query page.

## Testing

```sh
npx vitest run --config vitest.carriers-live.config.ts carriers/suto-logistics/adapter.live.test.ts
```

`SUTO_LOGISTICS_TRACKING_NUMBER` replaces the first public sample, and
`SUTO_LOGISTICS_UNKNOWN_NUMBER` the invented number.
