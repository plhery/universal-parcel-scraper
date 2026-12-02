# WF Express

WF Express (务沣国际, 青田务沣供应链管理有限公司) is a forwarder from Qingtian, Zhejiang, that ships parcels abroad. Its
site is wf-express.com.cn, built by i-ship (深圳市风禾尽起网络科技), whose logistics API its tracking page asks.

## How it works

1. `direct`: one `POST https://api.i-ship.cn/api/v1/tracks/infos` with `{"logistic_code":number,"shipper_code":"WF"}`,
   as the tracking page asks it, with no cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- A number the API holds nothing under comes back as an empty list. The reply lists waybills, each with the firm's
  number and its last-mile number; only the one asked for, as either, is read, and a reply that lacks it is refused.
- Rows are read as the page reads them: latest first, each with its wall clock, text and place. The waybill's own
  status stages the parcel as delivered (已送达) or out for delivery (派送中) only when no row is staged.
- The last-mile carrier is kept when the catalog knows its name, and its number when it differs from the one asked.
- A waybill with no row yet is listed without a history.

## Limitations

- No WF parcel has been seen found under a public number: the found reply is read as the tracking page reads it, and
  rows are staged by the shared wording rules. The live check covers the route and its not-found answer.
- No delivery estimate or weight.

## Numbers

No public page shows a WF number, so there is no rule and detection never offers the carrier: parcels reach it by an
explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

The catalog links to the tracking page with the number, which it looks up on load.

## Testing

Set `WF_EXPRESS_TRACKING_NUMBER` (and `WF_EXPRESS_UNKNOWN_NUMBER` for the not-found answer) outside the repository and
run `npm run test:carriers:live -- carriers/wf-express`.
