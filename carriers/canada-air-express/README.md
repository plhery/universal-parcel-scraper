# Canada Air Express

Canada Air Express (加拿大民航快递, Canada GTL Express) is run by Golden Territory Logistic of
Richmond, British Columbia. It carries parcels from Canada to China through agent stores in British
Columbia, Alberta, Saskatchewan and Toronto. Its site is air-gtc.com.

## Numbers

Its delivery waybills read G and eleven digits on the public sample, and a parcel also has a numeric
pre-order number. Other carriers' numbers share the shape, so detection has no rule for it.

## Retrieval

The adapter asks the waybill page, `main.air-gtc.cn/WaybillInfo.aspx?KeyWord=<number>`, which draws
its answer on the server without a session or CAPTCHA. The page heads the rows with the delivery
waybill and lists the numbers the parcel goes by; the adapter checks the number asked is among them.
The rows come oldest first, each a wall clock and a sentence, in Chinese and again in English; the
adapter reads the Chinese ones. For a number it does not know, the page only alerts 该单号不存在 and
sends the visitor home.

The adapter keeps each row's sentence and the first place it names, and stages the rows by their scan
words (`statuses.json`), with the shared wording rules first. A store's name in the first row carries a
customer's nickname after a hyphen, which the adapter leaves out. A clause that names a courier, a
phone or who signed leaves the sentence for the result's own fields. The parcel's size is read. The
page can also show its weights and service, in a layout no recorded page has, so they are not.

## Links

The waybill page opens the number from its `KeyWord` parameter.

## Testing

```sh
npx vitest run --config vitest.carriers-live.config.ts carriers/canada-air-express/adapter.live.test.ts
```

`CANADA_AIR_EXPRESS_TRACKING_NUMBER` replaces the first public sample, and
`CANADA_AIR_EXPRESS_UNKNOWN_NUMBER` the invented number.
