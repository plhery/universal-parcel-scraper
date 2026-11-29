# ADIExpress

ADIExpress (安达易, adiexpress.fr), a Paris forwarder, ships parcels bought in France to China. Its search sends the
number to the etrackie tracker, whose API the adapter reads.

## How it works

1. `direct`: one `POST https://api.etrackie.com/v2/frontend/track` with `{"reference_no":"{number}"}`, as the page
   `etrackie.com/?order_no={number}` sends it. No cookie, token or account.
2. `retry`: one more request when the first fails to reach the API or hangs. The first gets half of the budget.

- `{"status":"failed","code":400,"message":"暂未查到与您单号相关的物流信息","data":[]}` is the tracker's answer for
  an order it does not know, which is not found. Another refusal is inconclusive. HTML is a browser check or a
  changed route, and a non-200 reply is a moved route or a request the API refuses.

## Notes

- The reply does not repeat the number. The tracker answers the whole number only, in either case, and not a part
  of it or a longer one, so a list of rows is read as the order asked.
- Rows are a text led by the city in brackets, such as 【法国巴黎】, and a wall clock without a zone, which each row
  keeps alone. The city becomes the location. `statuses.json` records each text with the city as 【…】.
- The reply names the onward number (`show_no`), a Hongkong Post number on the public sample. It becomes the
  delivery tracking number, and its carrier the delivery carrier, when detection gives the number to one carrier.
- A row's `comment` was empty on the public sample and is left out.
- etrackie's API takes no tenant, so it answers other forwarders' numbers as well; the adapter answers explicit
  selection only.

## Limitations

- The public sample stops at the flight; no sample shows the rows after it.
- No delivery estimate, weight, service name, sender or recipient.

## Numbers

The sample is BT and ten digits, a shape other carriers' rules take, so detection does not name ADIExpress, and the
adapter answers explicit selection for any order of 6 to 30 letters and digits. The sample and its source are in
[`numbers.json`](numbers.json).

## Links

`etrackie.com/?order_no={number}` opens the order on the tracker; a pasted
`www.adiexpress.fr/?_order_no_={number}` link, which redirects there, is read as ADIExpress's.

## Testing

`npm run test:carriers:live -- carriers/adiexpress` tracks the public sample, or the number in
`ADIEXPRESS_TRACKING_NUMBER`, and checks an invented order, or the one in `ADIEXPRESS_UNKNOWN_NUMBER`, reads as not
found.
