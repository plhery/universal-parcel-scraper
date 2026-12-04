# HSD Express

HSD Express (鸿速达国际物流, HongSuDa) is a Shenzhen forwarder founded in 2012, running
cross-border parcel lines from China. Its site is hsd-express.cn. Another Chinese line, 寰世达,
has been listed under the same English name; its numbers are not HSD Express's.

## How it works

HSD Express runs its own tenant of the Hualei (华磊) platform on its client site, `client.hsd-express.cn`, over
HTTPS. The adapter is the platform's ([hualei.ts](../gzyl/hualei.ts)) with this carrier's host:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

The tenant's `trackIndex.htm` page sends visitors to its login, so the tenant is `trackOnly`: the
interface's no-row answer is read as not found, without the page other tenants settle it with.
Recognition asks the same lookup. No account, key, cookie, CAPTCHA or browser is needed.

## Notes

- The home page's tracking box posts up to 20 numbers to the site's `/api/track/batch/`, which passes
  on the tenant's interface: it shows the no-row answer (`未查询到轨迹`) as the latest status of an
  unknown number, and of an order without scans too.
- No HSD Express parcel has been seen. The tenant answers an unknown number with the platform's own
  no-row reply; a found record is read in the layout the platform's other tenants give. Its own
  wordings have not been seen, so the shared wording rules stage the rows they read, and the rest
  keep no stage.
- Rows a partner abroad writes can come on its clock, which the record does not name, so every row
  keeps its wall clock.

## Limitations

- No number shape is known, so a delivery carrier's number in the record is not told from the
  forwarder's own and no delivery carrier is named.
- No delivery estimate or weight.

## Numbers

No public page shows one of its numbers or states their layout, so there is no rule and the corpus
holds no sample. Detection never offers the carrier: parcels reach it by an explicit carrier or a
universal provider's carrier name.

## Links

The tracking box takes numbers in its form, and the site's `/en/tracking?numbers=` page draws
17TRACK's widget rather than the tenant's answer, so the catalog gives no tracking link.

## Testing

Set `HONGSUDA_TRACKING_NUMBER` (and `HONGSUDA_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/hongsuda`.
