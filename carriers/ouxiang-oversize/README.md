# Ouxiang Oversize

Ouxiang Oversize (欧象超大件, 深圳市欧罗巴大件物流有限公司) carries oversized e-commerce goods from Shenzhen to Europe
by rail and truck, cleared and delivered to the door. Its site is www.chaodajian.com.

## How it works

1. `direct`: one `POST https://sys.chaodajian.com/cloud/app/tms/transit/api/WebsiteApi?op=Track` with the form body
   `key_word={number},&_os=web`, the request the guest tracking view of the firm's TMS makes; the site's
   Tracking&Tracing box opens that view. No login, session or CAPTCHA: the view sends an empty `token` header.
2. `retry`: one more request when the first fails to reach the lookup or hangs. The first gets half of the budget.

## Notes

- `{"code":200,"tracks":[]}` is the answer for a number the system does not hold: only that is not found. Another
  code is a refusal and inconclusive.
- A waybill can be asked by its waybill, warehouse (入仓号) or customer order number. Waybills whose numbers do not
  include the one asked are refused, as are several waybills under one warehouse or order number. Asked by another of
  its numbers, the waybill number is kept as the shipment number.
- Rows give no zone: each keeps its wall clock in `local_time`. A row's site code is kept as its location, and
  `channel_entity`, which the view heads as the means of transport, as the service. The customer order number and
  the rows' attachments are not kept.

## Limitations

- No Ouxiang waybill has been seen found under a public number: the found reply is read as the view reads it, and
  no wording of the firm's own is mapped; statuses are staged by the shared wording rules. The live check covers the
  route and its not-found answer.
- No delivery estimate or weight.

## Numbers

The view asks for the waybill number without stating a layout, and no public number is known, so there is no rule
and detection never offers the carrier. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

The view reads the number from its own box, not from its address, so there are no tracking links.

## Testing

`OUXIANG_OVERSIZE_TRACKING_NUMBER=… OUXIANG_OVERSIZE_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/ouxiang-oversize`
