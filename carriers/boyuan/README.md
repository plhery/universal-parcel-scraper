# Boyuan Supply Chain

Tracks shipments of Boyuan Supply Chain (博远供应链, Guangdong Boyuan), a Chinese cross-border
forwarder with small parcel lines to the United States, Europe, Britain and the Middle East. Its
site, boyuangyl.com, has a search form that opens the tracker.

## How it works

Boyuan runs its own tenant of the Hualei (华磊) platform at `tms.boyuangyl.com:8082`, which answers
over plain HTTP only. Its cloud answers the boyuangyl.com names with its block page for an
unregistered domain, while the server still answers its address, so the adapter asks
`134.175.219.52:8082`. The adapter is the platform's ([hualei.ts](../gzyl/hualei.ts)) with this
carrier's host:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

The tenant's `trackIndex.htm` page on port 8082 asks for a login, so the tenant is `trackOnly`: the
interface's no-row answer is read as not found, without the page other tenants settle it with. No
account, key, cookie, CAPTCHA or browser is needed.

## Notes

- No Boyuan parcel has been seen. The tenant answers an unknown number with the platform's own
  no-row reply; a found record is read in the layout the platform's other tenants give. Its own
  wordings have not been seen, so the shared wording rules stage the rows they read, and the rest
  keep no stage.
- Rows a partner abroad writes can come on its clock, which the record does not name, so every row
  keeps its wall clock.
- The search form posts to the tracker on port 443, whose certificate has expired, so the catalog
  sends people to the home page and the weekly canary probes it.

## Limitations

- A delivery carrier's number in the record is not told from the forwarder's own and no delivery
  carrier is named.
- No delivery estimate or weight.

## Numbers

Its tracking numbers read `BY`, fourteen digits and `CN`. ParcelsApp names DHLink beside Boyuan for
one on a US line, so the rule is low confidence and shared with [DHLink](../dhlink/README.md).
Recognition asks DHLink about such numbers and never Boyuan, which declares no recognition: a number
DHLink knows stays DHLink's, and the rest reach Boyuan by an explicit carrier or a universal
provider's carrier name.

## Links

Links to the tracker's `trackIndex.htm` give the number as `documentCode`.

## Testing

Set `BOYUAN_TRACKING_NUMBER` (and `BOYUAN_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/boyuan`.
