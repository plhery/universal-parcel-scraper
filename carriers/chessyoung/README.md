# ChessYoung International

ChessYoung International (深圳棋洋国际物流有限公司, chessyoung.com) is a Shenzhen forwarder for cross-border e-commerce
imports into China: parcels bought abroad pass its Hong Kong warehouse and customs clearance, and it also handles air
export declarations and Hong Kong warehousing. Its site's 物流查询(新版) page tracks its own numbers (棋洋单号).

## How it works

1. `direct`: one `GET http://route.chessyoung.com/Home/GetRoute?QYCode=<number>`, the request the tracking page sends,
   with no cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- Only `code` "400" with the tracker's own message 找不到该单号信息！ ("no information for this number") is not
  found. Other codes and messages, malformed replies and any status but HTTP 200 are errors.
- The reply's rows do not repeat the number; the number is bound by the request alone.
- Rows give `createDate` without a zone: each keeps its wall clock in `local_time`. A time written with an offset
  would stay an instant.
- The tracker gives no status codes: rows are staged by the shared wording rules, and a row they do not read has no
  stage.
- Each row repeats the shipment's destination, a place name rather than a country; it is kept when the rows agree.
- The older 物流查询 page asks `http://47.112.206.26:8010/api/Logistics`, the same server, and answers in HTML; the
  adapter reads the JSON route of the newer page.

## Limitations

- No ChessYoung number has been seen found: the found reply is read as the page's script draws it. The live check
  covers the route and its not-found answer.
- The site and tracker are served over plain HTTP only.
- No locations, weight or expected delivery.

## Numbers

No public page shows a number, so there is no rule and detection never offers the carrier. The adapter takes 4 to 40
letters, digits and hyphens with a digit.

## Links

The page keeps no number in its address, so there is no tracking link.

## Testing

Set `CHESSYOUNG_TRACKING_NUMBER` (and `CHESSYOUNG_UNKNOWN_NUMBER` for the not-found answer) outside the repository
and run `npm run test:carriers:live -- carriers/chessyoung`.
