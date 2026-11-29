# Yuansu Freight

Yuansu Freight (鸢速货运, yuansuhy.com), a Shanghai carrier, moves orders between transfer centres in China. Its
site's form, plain HTTP only, sends the order number to a lookup the adapter reads.

## How it works

1. `direct`: one `POST http://yuansuhy.com/order/queryMsg` with the form field `orderNo`, as the page's form sends
   it. No cookie, token, captcha or account.
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets half of the budget.

- `{"msg":"订单不存在","code":-1}` is the tracker's answer for an order it does not know, which is not found. Another
  refusal is inconclusive. HTML is a browser check or a changed route, and a non-200 reply is a moved route.

## Notes

- The reply does not repeat the number. The tracker answers the whole number only, and not a part of it or a
  longer one, so a list of rows is read as the order asked.
- Rows fill the page's six numbered slots oldest first, as `{"1":"已揽件","1_time":"…"}`. Each is a text naming the
  transfer centres in brackets and a wall clock without a zone. The centres are in China, so each row keeps its
  wall clock and gains the instant it is in Shanghai. The centre that scanned the row becomes the location.
- `statuses.json` records each text with the centres as 【…】.
- A row naming a person or a phone is left out; no public row has shown one.

## Limitations

- The page shows six slots, so a longer history may be cut by the tracker itself.
- No delivery estimate, weight, service name, sender or recipient.

## Numbers

The sample is ten digits, a shape other carriers' rules take, so detection does not name Yuansu, and the adapter
answers explicit selection for any order of 6 to 30 letters and digits. The sample and its source are in
[`numbers.json`](numbers.json).

## Testing

`npm run test:carriers:live -- carriers/yuansuhy` tracks the public sample, or the number in
`YUANSUHY_TRACKING_NUMBER`, and checks an invented order, or the one in `YUANSUHY_UNKNOWN_NUMBER`, reads as not found.
