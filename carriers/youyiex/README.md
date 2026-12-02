# Youyiex

Youyiex (邮易保税, 南昌邮易保税供应链) is a Nanchang cross-border forwarder that ships by air and clears customs. Its
site is yygj.youyiex.com and its tracker track.youyiex.com.

## How it works

1. `direct`: one `POST http://intl.youyiex.com/prod-api/api/queryTrack` with `waybillNo={number}`, as the tracker's
   results page asks it, with no cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- Both hosts serve plain HTTP only.
- A number the firm does not hold comes back as one row with no time, "订单格式有误或当前邮件暂无轨迹信息！": only
  that, or no rows, is not found. Every row names its number, and rows for another number are refused.
- Rows are read as the page reads them: oldest first, each with its wall clock, text and city.

## Limitations

- No Youyiex parcel has been seen found under a public number: the found reply is read as the tracking page reads it,
  and rows are staged by the shared wording rules. The live check covers the route and its not-found answer.
- No delivery estimate or weight.

## Numbers

No public page shows a Youyiex number, so there is no rule and detection never offers the carrier: parcels reach it
by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

The catalog links to the tracker's results page with the number, which it looks up on load.

## Testing

Set `YOUYIEX_TRACKING_NUMBER` (and `YOUYIEX_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/youyiex`.
