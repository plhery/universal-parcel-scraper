# Meiyi International Logistics

Tracks shipments of Meiyi International Logistics (美易国际, 深圳市美易国际物流有限公司), a Shenzhen
forwarder selling sea freight and trucking to Europe and the United States, freight to Amazon's
warehouses, international express and overseas warehouses. Its site is my-express.cn.

## How it works

Meiyi runs its own tenant of the T6 platform (T6国际物流专线管理系统) at `8.129.30.247:9999`, over
plain HTTP only; its login page names it. The requests, checks and rows are the platform's, in
[Eudore's `t6.ts`](../eudore/t6.ts), with this tenant's origin:

1. `direct`: `POST /trackList` searches the number in the platform's number fields, then
   `POST /trackItem` asks for the timeline of the waybill found. A number the tenant holds nothing
   under is `{"code":0,"data":[],"count":0}`, which is not found.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

Recognition asks the same lookup. No account, cookie, CAPTCHA or browser is needed.

## Notes

- The tracking page on my-express.cn posts to a Kingtrans tenant that no longer answers; the T6
  tracker is the one that does.
- No Meiyi parcel has been seen. A found waybill is read in the layout of the platform's other
  tenant. The line's own wordings have not been seen, so the status map holds none: the shared
  wording rules stage the rows they read, and the rest keep no stage.
- Rows keep their wall clocks and are dated on their place's clock, as on the platform's other
  tenant, with their postcodes and whoever signed (`signed_by`). The search's postcode is
  `receiver_address`. FBA shipment ids are kept out of the rows.

## Limitations

- No delivery estimate or weight, and no delivery carrier.
- The tracker has no HTTPS, so the number crosses the network in clear text, and the weekly probe
  has no canary page for the carrier.

## Numbers

No public page shows one of its numbers, so there is no rule and the corpus holds no sample.
Detection never offers the carrier: parcels reach it by an explicit carrier or a universal
provider's carrier name.

## Links

The tracker's `/track` page with the number as `waybillnumber` fills its search field with it.

## Testing

Set `MEIYI_TRACKING_NUMBER` (and `MEIYI_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/meiyi`.
