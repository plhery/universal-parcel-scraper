# DPS Logistics

DPS Logistics (达派思, 深圳市达派思供应链有限公司) is a Shenzhen supply-chain forwarder of air, sea and rail freight
and express from China. Tracked through the order search on www.worlddps.com.

## How it works

1. `direct`: one `POST https://www.worlddps.com/prod-api/client/logistics/noToken/getLogistics` with
   `{"odds": [number]}`, the request the `/order-serch` page sends. No cookie, token, CAPTCHA or account is needed. The
   reply is JSON, `{code, msg, data}`, with `data` the orders found: each has its number (`odd`), a status code, the
   origin and destination countries and its rows (`logisticsInfors`, a clock and a text each).
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets half of the budget,
   so the retry fits in the rest.

- The lookup matches more than the order number: a short or partial query lists other customers' orders. Only the
  order whose `odd` is the whole number asked is read. An empty `data` is the system's answer for a number it holds
  no order under, which is not found; a list without that order settles nothing and is indeterminate.
- A code other than 200 in the envelope is a refusal, never not found.
- The order's status code is the page's headline and gives the stage; its labels come from the page's script. The
  rows are free text that the shared wording rules stage when they can.
- Rows keep their wall clocks, with no instant, as the site gives no zone and rows name no place.
- The page has no tracking link: the number goes only in the request body.

## Limitations

- No DPS order has been seen found: the found reply is read in the layout the page's script reads, and the firm's
  row texts have not been seen.
- No location, delivery estimate, weight, sender or recipient.

## Numbers

No public page shows one of its numbers, so there is no rule and the corpus holds no sample. Detection never
offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier name. The adapter
answers any number of 8 to 40 letters and digits with a digit.

## Testing

Set `DPS_LOGISTICS_TRACKING_NUMBER` (and `DPS_LOGISTICS_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/dps-logistics`.
