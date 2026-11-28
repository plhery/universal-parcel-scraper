# Chengyang Express

Chengyang Express (程洋快递, CY Express, chengyangex.com) takes parcels in at its operations centre near
Chicago, flies them to China, clears them through Chinese customs and passes them to a courier in China.
Tracked through the lookup behind the tracking field on its home page.

## How it works

1. `direct`: one `GET https://www.chengyangex.com/Home/QueryLogisticsInfor?OrderNo={number}`, the request
   the home page's script sends. It needs no cookie, token, account or browser. The reply is JSON,
   `{Result, Data, ErrorCode, ErrorInfor}`, with the rows newest first in `Data`.
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets half of the
   budget, so the retry fits in the rest.

- `Result` false with no data and `ErrorInfor` 未找到物流信息 is the answer for a number the tracker does not
  know. Any other refusal is inconclusive, HTML is a browser check or a changed route, and a non-200 reply
  is a moved route.
- The reply does not repeat the number. The lookup matches the whole number in either case and answers a
  shorter one as unknown, so a reply stands for the number asked.

## Notes

- Each row is a sentence (`Reason`) under a broad heading (订单处理, 在途, 清关) and the party that wrote it
  (`EditNames`): the member portal, the Chicago operations centre or the firm itself. The sentence is the
  description and gives the stage through `statuses.json`; an operations centre is kept as the place.
- Paying (已付款) and closing the order (已完成) move nothing. The firm closes orders in bulk months after
  the hand-off, so 已完成 keeps the stage before it and is not read as a delivery.
- The reply states no zone, and the rows of the member portal, the operations centre and the staff in
  China need not share a clock, so every row keeps its wall clock alone.

## Limitations

- The tracker stops when customs releases the parcel to a courier in China and names neither the courier
  nor its number, so the delivery itself is not seen.
- No delivery estimate, weight, service, sender or recipient.
- The home page opens the lookup from a field and has no address for one parcel, so the catalog links
  none.

## Numbers

The public sample is IL and thirteen digits, a shape nothing documents as the firm's alone, so detection
does not offer Chengyang Express and the adapter answers explicit selection of 8 to 30 letters and digits.
The sample and its source are in [`numbers.json`](numbers.json).

## Testing

`npm run test:carriers:live -- carriers/chengyangex` tracks Kuaidi100's test number, or the number in
`CHENGYANGEX_TRACKING_NUMBER`, and checks an invented number, or the one in `CHENGYANGEX_UNKNOWN_NUMBER`,
reads as not found.
