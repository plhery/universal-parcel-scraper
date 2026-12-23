# YITU

YITU (义途, Yiwu Yitu Supply Chain) runs dedicated small-parcel lines for online sellers from Yiwu
to Europe, North America and Australia, where local carriers such as DHL and USPS deliver the
parcels. Tracked through its tenant of the rtb56 tracking platform.

## How it works

1. `direct`: one `GET http://ytgyl.rtb56.com/webservice/Service.ashx` with `method=track` and the
   number, signed as the platform's pages sign it. It needs no cookie, token, account or browser.
   [`../yypost/rtb56.ts`](../yypost/rtb56.ts) builds the request and reads the reply.
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets
   half of the budget, so the retry fits in the rest.

Recognition asks the same lookup.

- The company's site, ytgyl.com, links the tenant's tracking page. Both answer only plain HTTP. The
  tenant's page opens its empty search form whatever number the address names, so portal links open
  that form.
- A number with no waybill is HTTP 200 with `"success":0` and "No query to track information", which
  is not found. Any other message, such as "The service is busy", is inconclusive, and a 404 or a
  redirect is a moved route.
- Only the entry whose `server_hawbcode` is the whole number asked is read; the merchant's reference
  never is.

## Notes

- Each row states an offset, `+08:00` on most, the delivering carrier's rows at the destination
  included, so the offset is not always the row's, and rows stating it keep their wall clocks. A row
  stating another offset is on UTC's clock: YWE's order record came with `-05:00` on the digits of
  the instant YWE's own tracker gives it, and the order data with `+00:00`. The result keeps the
  tracker's order.
- On a parcel whose onward number is GOFO Netherlands', GOFO's rows in English state `+08:00` on digits
  two hours ahead of UTC, in winter too: GOFO's own tracker gives the same scans, to the second. They
  are dated on `+02:00`.
- YITU's first scans carry a code (`IR`, `AF`, `DF`); its later ones come in Chinese without one.
  Both are mapped in [`statuses.json`](statuses.json); the delivering carrier's English scans go
  through the shared wording rules.
- `channel_hawbcode` is kept as the onward number once the line gives one. `signatory_name`
  is `signed_by` once the parcel is delivered. The merchant's reference is not kept.

## Limitations

- No delivery estimate or weight.
- The delivering carrier is not named, so an onward number comes without a carrier.
- ParcelsApp names the line by its slug, `ytgyl-cn`, and keeps the digits of its rows without their
  offsets, so its copies keep their wall clocks, as the adapter's do: read on YITU's clock, they
  put DHL's scans in Germany seven hours early and YWE's order record eight.

## Numbers

Waybills are Y, twelve digits and T. No other carrier writes that shape and YITU's tracker answers every
public sample, so the rule is high confidence. The samples and their sources are in [`numbers.json`](numbers.json).

## Testing

`YITU_TRACKING_NUMBER=… YITU_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/yitu`
