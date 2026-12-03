# CZL Express

CZL Express parcels are tracked on its own tracker.

CZL Express (苍正国际物流), based in Shanghai, books international express with DHL, UPS, FedEx
and SF Express and runs its own duty-paid and duty-unpaid lines on its own transport system. Its
site is exp.czl.net.

## Numbers

Shipments it books with an express carrier get that carrier's number once they reach its
warehouse, and those carriers' rules read them. No public page shows a number of its own lines
or states their layout, so there is no rule.

## How it works

The tracker on exp.czl.net embeds `tms-go.czl.net/track/`, whose script posts numbers to
`tms-go.czl.net/api/tms/track-search`, a relay to CZL's tenant of the Hualei (华磊) platform. The
adapter is the platform's ([hualei.ts](../gzyl/hualei.ts)) with that relay:

1. `direct`: one POST of the number as `documentCode`, ended by a line break as the page sends it.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

No key, cookie or CAPTCHA is needed. The relay answers in the platform's layout, and its no-row
answer, 未查询到轨迹, is the tracker's not-found: the tenant's own tracking page cannot be reached.

## Notes

- No CZL record has been seen. A found record is read in the layout the platform's other tenants
  give, which the tracker's script reads too; the shared wording rules stage its rows.
- Rows a partner abroad writes can come on its clock, which the record does not name, so every row
  keeps its wall clock.
- The tracker also asks `api/tms/track-carrier` for an express carrier's own scans of a number CZL
  booked. The adapter leaves that out: those carriers' own adapters track their numbers.

## Limitations

- No delivery estimate or weight.

## Links

Tracking links carry the number as `query` on the tracking page or the tracker it embeds.

## Testing

Set `CZL_EXPRESS_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/czl-express`. The not-found check asks an invented number, or
`CZL_EXPRESS_UNKNOWN_NUMBER` when set.
