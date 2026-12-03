# Qianxiang Box

Qianxiang Box (千象盒子, 千象盒子科技仓储（深圳）有限公司) runs overseas warehouses in Spain, France, Poland, the United
States, Mexico, Brazil, Chile and Australia from Shenzhen: line haul into them, dropshipping, FBA transfers and
local delivery. Its site is qxbox.com; its public portal at track.qxbox.com tracks its waybills.

## How it works

1. `direct`: one `POST https://track.qxbox.com/api/express/tracking/batch-query` with `{"waybillNos": [<number>]}`,
   the request the portal's waybill search sends, with no cookie or token.
2. `retry`: one more request when the first fails to reach the portal or hangs. The first gets half of the budget.

## Notes

- Only an accepted query (`code` 200 or 0) with an empty `data` is not found: the portal reads it as 未找到匹配的运单
  ("no matching waybill"). Other codes, malformed replies and any status but HTTP 200 are errors.
- The reply lists one record per waybill found; the adapter reads the one whose `waybillNo` is the number.
- Each row's `recordType` is the label the portal colours it by, and the map stages the portal's sixteen labels. A
  shipment into a warehouse ends with 已上架 ("shelved"), read as delivered. Other labels take the shared wording rules.
- The portal shows each row's day alone. A row time written with an offset stays an instant; one written without keeps
  its day, as the portal draws it. Rows are ordered by their full times, newest first.
- `destination` is a country code, kept as the destination country.

## Limitations

- No Qianxiang Box waybill has been seen found: the found reply is read as the portal's script draws it. The live
  check covers the route and its not-found answer.
- No weight or expected delivery.

## Numbers

The portal's examples are a customer code, a day and a sequence joined by hyphens; they are not found. No public page
shows a waybill, so there is no rule and detection never offers the carrier. The adapter takes 4 to 60 letters, digits
and hyphens with a digit.

## Links

The portal keeps no number in its address, so there is no tracking link.

## Testing

Set `QIANXIANG_BOX_TRACKING_NUMBER` (and `QIANXIANG_BOX_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/qianxiang-box`.
