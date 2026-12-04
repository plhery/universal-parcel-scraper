# Jinyue Freight fixtures

Replies of the tracking page's `prod-api/front/track/public/query` call.

- `found-synthetic.json`: synthetic, in the layout the tracking page's script reads: the customer, waybill and onward
  numbers, the destination, the dates, the status key and the scans, some headed by a status key and some by words.
- `not-found.json`: the tracker's reply for `TEST0000000001`, an invented number: code 500 "未找到相关运单信息".
