# HZT International Logistics

Tracks shipments of HZT International Logistics (豪泽通国际物流), based in Shenzhen, which runs small-parcel lines from
China to the United Kingdom, the United States, Canada and Europe. Its site is hztgjwl.com.

## How it works

The waybill query at `hztgjwl.com/query/` asks `hztgjwl.com/api/selectTrack`, which passes on the track interface of
its Hualei (华磊) tenant unchanged; the tenant's own host is not shown. The adapter is the platform's
([hualei.ts](../gzyl/hualei.ts)) with the site as the tenant's host and that path:

1. `direct`: one `GET https://hztgjwl.com/api/selectTrack?documentCode=<number>`.
2. `retry`: the same read once more after a request fails to reach the site or hangs.

The relay serves nothing else, so the tenant is `trackOnly`: the interface's no-row answer, 未查询到轨迹, is read as
not found, as the query page shows it, for an order without scans too. Recognition asks the same lookup. No account,
key, cookie, CAPTCHA or browser is needed.

## Notes

- No HZT parcel has been seen. The relay answers an unknown number with the platform's own no-row reply; a found
  record is read in the layout the platform's other tenants give, which the query page's script draws. Its own
  wordings have not been seen, so the shared wording rules stage the rows they read, and the rest keep no stage.
- Rows a partner abroad writes can come on its clock, which the record does not name, so every row keeps its wall
  clock.
- The query page also shows the shipper's reference, the recipient's name and who signed; none is read.
- The page's script holds a second lookup, `api/getCompanyTrack` with a token, which its button does not call.

## Limitations

- No number shape is known, so a delivery carrier's number in the record is not told from the forwarder's own and no
  delivery carrier is named.
- No delivery estimate or weight.

## Numbers

No public page shows one of its numbers or states their layout, so there is no rule and the corpus holds no sample.
Detection never offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

Its waybill query looks numbers up in place, so no address names one.

## Testing

Set `HZT_TRACKING_NUMBER` (and `HZT_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/hzt`.
