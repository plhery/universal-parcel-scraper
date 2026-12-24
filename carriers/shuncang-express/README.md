# Shuncang Express

Shuncang Express (顺仓科技（深圳）有限公司, sc-express.cn) is a Shenzhen cross-border forwarder with its own lines to
the European Union, the United Kingdom, the United States, Canada and Australia, mostly for consolidators. Its site
links its logistics system's public tracking page, `http://120.79.98.64:8888/#/track`.

## How it works

1. `direct`: one `GET http://120.79.98.64:8888/prod-api/order/track/html/getTrackByTrackNoNumberList` with
   `waybillStr=<number>` and `secretkey`, the request the tracking page sends, with no cookie or login. The key is the
   page's port encrypted with AES-256-CBC under the key and IV its script gives every visitor; the tracker answers
   非法请求 without it.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- The reply holds one record per number asked, named by `searchNumber`. Only an accepted query (`code` 200) whose
  record for the number has `code` 0 is not found: the page lists it under 查询失败. Other codes, malformed replies,
  a record for another number and any status but HTTP 200 are errors.
- The tracker finds a shipment by its waybill, customer reference or transfer number alike.
- The row field `trackDateUtc8` names its clock, UTC+8, so each row is an instant on it.
- The tracker gives no status codes: rows are staged by the shared wording rules, and a row they do not read has no
  stage.
- `destination` is kept as the destination country when it is a two-letter code.
- The transfer number (`trackNumber`), which the shipment goes on under, is the delivery number, without a
  carrier: the reply does not name one.

## Limitations

- No Shuncang Express number has been seen found: the found reply is read as the page's script draws it. The live
  check covers the route, the key and its not-found answer.
- The tracker is an address on port 8888 over plain HTTP, and its legacy page on port 8080 does not answer.
- No weight or expected delivery.

## Numbers

No public page shows a number, so there is no rule and detection never offers the carrier. The adapter takes 5 to 40
letters, digits and hyphens with a digit.

## Links

The page keeps no number in its address, so there is no tracking link.

## Testing

Set `SHUNCANG_EXPRESS_TRACKING_NUMBER` (and `SHUNCANG_EXPRESS_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/shuncang-express`.
