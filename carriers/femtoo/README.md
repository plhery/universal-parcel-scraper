# Femtoo

Femtoo (飞秒跨境物流, 飞秒供应链) is a Chinese forwarder to the Gulf states: first leg, customs clearance, overseas
warehousing and last-mile delivery. The tracking page on its site, femtoo.cn, embeds its tracker, look.femtoo.cn,
which the adapter reads.

## How it works

1. `direct`: one `POST https://look.femtoo.cn/api/front/logistics/list` with `{"codes":"<number>"}`, the request
   the tracker sends. No cookie, token, CAPTCHA or account is needed. The reply is JSON, `{code, msg, data}`, with
   the orders found in `data`.
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets half of the budget,
   so the retry fits in the rest.

- `code` 200 with an empty `data` is the page's 未查询到数据 ("no data found"), which is not found. Any other `code`
  is a refusal.
- Only the order whose `preBillCode` is the whole number asked is read; a reply without it is indeterminate.
- The rows give no code, so the shared wording rules stage the order's status text (`statusMsg`) and its rows.
- Rows keep their wall clocks, with no instant, as the tracker gives no zone and its rows come from China and the
  Gulf. Rows without a time are left out.

## Limitations

- No Femtoo order has been seen found: the found reply is read in the layout the page's script reads, and its
  wording has not been seen.

## Numbers

No public page shows one of its numbers, so there is no rule and the corpus holds no sample. Detection never
offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier name. The adapter
answers any number of 5 to 40 letters and digits with a digit.

## Links

The tracker reads the number from its `code` parameter and looks it up on load.

## Testing

Set `FEMTOO_TRACKING_NUMBER` (and `FEMTOO_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/femtoo`.
