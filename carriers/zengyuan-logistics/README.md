# Zengyuan International Logistics

Zengyuan International Logistics (增沅国际物流, 增沅物流, zywlchina.cn) is a Dongguan forwarder with its own air, road
and sea lines to Myanmar, Pakistan, Morocco and Afghanistan, delivered duty paid. Its site's 轨迹追踪 box tracks a
shipment by its warehouse entry number (入仓单号) or by the domestic courier number the goods came into the warehouse
under (快递单号).

## How it works

1. `direct`: one `POST https://zyhy.zygjwlgyl.com/api/hy_order_track.php` with `{"order_sn": <number>}`, the request
   the site's tracking script (`cssnew/orderTrack.js`) sends, with no cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- Only `error` "F" with the tracker's own 没有数据 ("no data") is not found. Other messages, such as 查询单号不能为空
  for an empty query, malformed replies and any status but HTTP 200 are errors.
- The reply lists one entry per shipment found; the adapter reads the one whose warehouse entry or courier number is
  the number. The warehouse entry number is kept as the canonical number.
- Row times are Unix seconds, so each row is an instant.
- The tracker gives no status codes: rows are staged by the shared wording rules on the Chinese wording and its
  English line, and a row they do not read has no stage. The Chinese wording is the description.
- The weight is kept, and the transport mode as the service, with the page's labels (海运, 空运, 铁路, 汽运). The
  piece count and volume are left out.
- The site's older `cx.zywlchina.cn` form is a separate legacy page; the adapter reads the route the current site uses.

## Limitations

- No Zengyuan number has been seen found: the found reply is read as the site's script draws it. The live check
  covers the route and its not-found answer.
- No locations or expected delivery.

## Numbers

No public page shows a number, so there is no rule and detection never offers the carrier. Courier numbers it finds
belong to other carriers' shapes. The adapter takes 5 to 40 letters, digits and hyphens with a digit.

## Links

The site keeps no number in its address, so there is no tracking link.

## Testing

Set `ZENGYUAN_LOGISTICS_TRACKING_NUMBER` (and `ZENGYUAN_LOGISTICS_UNKNOWN_NUMBER` for the not-found answer) outside
the repository and run `npm run test:carriers:live -- carriers/zengyuan-logistics`.
