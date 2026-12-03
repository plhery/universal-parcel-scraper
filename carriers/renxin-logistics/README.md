# Renxin Logistics

Renxin Logistics (上海任鑫物流有限公司), in Shanghai, is a forwarder whose site is shrx56.com. Its site posts its tracking box to its tracker on
YUNTISOFT's forwarder system, `shrx56.ytdns.net`.

## How it works

1. `direct`: one `GET http://shrx56.ytdns.net/AjaxHandler/AjaxHandler.ashx?action=getTrack&no={number}`, as the
   tracker's page `/member/ViewTracking.aspx` sends it, with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

The request, the reply's checks and the reading of its rows are in [`yuntisoft.ts`](../vanj-express/yuntisoft.ts), which [VANJ Express](../vanj-express/README.md) also uses.

## Notes

- A number the tenant does not hold comes back with `Status` 运单不存在 and no rows: only that is not found. A
  reply whose `IsSuccess` is false or that holds no waybill is inconclusive, and a waybill that does not carry the
  number asked is refused.
- Rows give no zone, and none of the firm's has been seen: each keeps its wall clock in `local_time`.
- The reply's other numbers, destination country and status line are not read: the status line's wordings have not
  been seen, and no field names the carrier of the other numbers.

## Limitations

- No parcel of this firm has been seen found: the found reply is read as the tracker's page reads it, and rows are
  staged by the shared wording rules. The live check covers the route and its not-found answer.
- No delivery estimate, weight or delivery carrier.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier: parcels
reach it by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits
and hyphens.

## Links

The tracking page opens the number from its `no` parameter. It is served over plain HTTP only.

## Testing

Set `RENXIN_LOGISTICS_TRACKING_NUMBER` (and `RENXIN_LOGISTICS_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/renxin-logistics`.
