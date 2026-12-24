# Suning Logistics

Suning Logistics (苏宁物流), the logistics arm of the Suning retail group, stores and delivers parcels and
large appliances across China, with installation. Its site is wuliu.suning.com.

## Numbers

Its parcels' waybills are SN, two letters or digits and eleven digits; detection suggests Suning for
that shape at low confidence. A store's order can also be followed by its thirteen digits, a plain
shape other carriers share. A court decision also prints a sixteen-digit waybill with leading zeroes.

## Retrieval

The waybill query page lists the numbers it is given behind a slider CAPTCHA, then opens each one's
rows with `home/queryLogisticsDetail.htm`, which takes `expressNo` in a form post without the
CAPTCHA's token or a session. The adapter makes that post. The site refuses addresses outside China with
HTTP 403. Its JSON reply holds `stepList`, rows of a
China wall clock and a sentence, oldest first, or the number alone in `expressNo` for a waybill it does
not know. The rows do not repeat the number, so only the not-found reply is checked against it.

The adapter keeps each row's sentence and the first centre it names, and stages the rows by their scan
words (`statuses.json`), with the shared wording rules first. It takes out any clause that names a
courier, the signatory or a phone: the delivery rows give the courier's name and part of a phone. Those three are
result fields, and so is the newest day a row says the parcel is to arrive.

## Links

Its waybill query posts its form, so no address names a number.

## Testing

```sh
npx vitest run --config vitest.carriers-live.config.ts carriers/suning-logistics/adapter.live.test.ts
```

`SUNING_LOGISTICS_TRACKING_NUMBER` replaces the first public sample, and
`SUNING_LOGISTICS_UNKNOWN_NUMBER` the invented number.
