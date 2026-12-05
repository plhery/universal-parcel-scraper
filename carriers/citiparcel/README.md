# Citiparcel

Citiparcel (诚邮达) is a Shenzhen cross-border forwarder; i-eparcel (爱派仓配) is the warehousing brand on the same
site, i-eparcel.com. 17TRACK lists both under that site and one contact. The site's tracking box asks the firm's
system under Citiparcel's client code, so one carrier covers both names.

## How it works

1. `direct`: one `GET http://i-eparcel.com/prod-api/api/aiProvides/getTrackByTrackNoNumberList` with
   `clientCode=CYD-FY065` and `waybillStr=<number>`, the request the tracking box sends, with no cookie or login. The
   tracker answers 缺少必要参数 without a client code and 客户不存在 with one it does not know.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- The reply holds one record per number asked, named by `searchNumber`. Only an accepted query (`code` 200) whose
  record for the number has `code` 0 is not found. A refused query (`code` 500), malformed replies, a record for
  another number and any status but HTTP 200 are errors.
- The row field `trackDateUtc8` names its clock, UTC+8, so each row is an instant on it. A row's `content` follows its
  `info` in the description, as the page prints them.
- The tracker gives no status codes: rows are staged by the shared wording rules, and a row they do not read has no
  stage.
- `destination` is kept as the destination country when it is a two-letter code.

## Limitations

- No Citiparcel number has been seen found: the found reply is read as the page's script draws it. The live check
  covers the route, the client code and the not-found answer.
- The site's certificate has lapsed, so the tracker is asked over plain HTTP.
- No weight or expected delivery.

## Numbers

No public page shows a number, so there is no rule and detection never offers the carrier. The adapter takes 5 to 40
letters, digits and hyphens with a digit.

## Links

The page keeps no number in its address, so there is no tracking link.

## Testing

Set `CITIPARCEL_TRACKING_NUMBER` (and `CITIPARCEL_UNKNOWN_NUMBER` for the not-found answer) outside the repository
and run `npm run test:carriers:live -- carriers/citiparcel`.
