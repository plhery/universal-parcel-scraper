# DpdEx

DpdEx (多普达国际, Shenzhen Duopuda Smart Logistics) is a Shenzhen forwarder with air parcel lines
from China to Europe for cross-border e-commerce, where local carriers such as Evri and iMile
deliver the parcels. Its site is duopudaexpress.com. It is not part of DPD. Tracked through its
tenant of the rtb56 tracking platform.

## How it works

1. `direct`: one `GET https://client.duopudaexpress.com/webservice/Service.ashx` with
   `method=track` and the number, signed as the platform's pages sign it. It needs no cookie,
   token, account, CAPTCHA or browser. [`../yypost/rtb56.ts`](../yypost/rtb56.ts) builds the
   request and reads the reply.
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets
   half of the budget, so the retry fits in the rest.

- A number with no waybill is HTTP 200 with `"success":0` and "No query to track information",
  which is not found. Any other message is inconclusive, and a 404 or a redirect is a moved route.
- Only the entry whose `server_hawbcode` is the whole number asked is read; the merchant's
  reference never is.
- The tracking page, `track_query.aspx`, ignores a number in its address, so the catalog's link
  opens its empty search form. That search can ask for a slider CAPTCHA; the lookup beside it
  does not.

## Notes

- Scans are wall clocks without an offset, and the result keeps the tracker's order. DpdEx's own,
  on the clock of where they are made, keep `local_time`. The export, airport and flight rows are
  filed in batches, a few hours apart to the second.
- The delivering carrier's rows are on another clock from one parcel to the next, between UTC and
  China's, even for one carrier in one country. Its record of the order is made with DpdEx's own
  (`IR`), so the whole hours between the two give that clock and the instants of its rows. When it
  has no such record, as La Poste's, its rows are on its country's clock and keep `local_time`.
- DpdEx's own scans carry a code, mapped in [`statuses.json`](statuses.json); the delivering
  carrier's come without one or with one of the platform's (`PU`, `OK`), at times after its site in 【】, and go through the shared wording
  rules unless the map names them. A failed delivery that says the parcel goes back is a return
  under way, and "派送失败-已退回海外仓" is its end, at the forwarder's overseas warehouse.
- `channel_hawbcode` is the delivering carrier's number, kept as the onward number. Who
  signed is `signed_by` once the parcel is delivered. The merchant's reference is not
  kept.

## Limitations

- No delivery estimate or weight.
- The delivering carrier is not named apart from its wording, so the onward number comes
  without a carrier.

## Numbers

Waybills are `DPE` and eleven digits. The tracker answers every public sample, delivered in France, Portugal
and Italy, so the rule is high confidence. The samples and their sources are in [`numbers.json`](numbers.json).

## Testing

`DPDEX_TRACKING_NUMBER=… DPDEX_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/dpdex`
