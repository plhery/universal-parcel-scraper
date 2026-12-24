# Tiansheng Cross-border

Tiansheng Cross-border (天盛跨境供应链（广东）有限公司) is a Guangzhou forwarder for the United States: sea and air
lines, customs clearance and its own warehouses and trucks there. Amazon lists it as a FIST and SPN carrier. Its
site's "轨迹查询" (track query) link opens its own tracking page, track.tiansheng.vip.

## How it works

1. `direct`: `POST http://track.tiansheng.vip/prod-api/bill/wayBill/traceOrderNodeInfo` with `[number]`, the request
   the tracking page makes, with no key, cookie or CAPTCHA. The site answers over plain HTTP only.
2. `retry`: one more lookup when the first fails to reach the site or hangs. The first gets half of the budget.

## Notes

- The reply lists an entry for each number asked. An entry whose system number and rows are empty is a number the
  firm holds nothing under, which the page reads as "系统中暂无该单号". Any other code, or no entry for the number, is
  an unfinished lookup.
- The page takes the system number, the customer's order number and the forwarding number, and its entry names the
  number asked as `currentNo`. Only that entry is read.
- The status label gives the current stage when its wording names one, else the newest staged row does. The
  destination is kept when its name is one the shared country names know.
- Rows are read newest first. Their times carry no zone, so they are kept as wall clocks.
- The forwarding number is kept as the last-mile carrier's. The postcode and the customer's order number are not kept.

## Limitations

- No Tiansheng waybill has been seen found under a public number. The found reply is read as the tracking page reads
  it, and rows are staged by the shared wording rules. The live check covers the route and its not-found answer.
- No place or delivery estimate.
- The page does not take a number from its address, so there is no tracking link.

## Numbers

No public page shows a Tiansheng waybill number, so there is no rule and detection never offers the carrier. Parcels
reach it by an explicit carrier or a universal provider's carrier name. The adapter takes 4 to 40 letters, digits and
hyphens.

## Testing

Set `TIANSHENG_CROSS_BORDER_TRACKING_NUMBER` (and `TIANSHENG_CROSS_BORDER_UNKNOWN_NUMBER` for the not-found answer)
outside the repository and run `npm run test:carriers:live -- carriers/tiansheng-cross-border`.
