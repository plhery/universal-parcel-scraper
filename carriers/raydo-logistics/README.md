# Raydo Logistics

Tracks shipments of Raydo Logistics, a Chinese forwarder. The tracking page on its site, raydoexp.cn, asks a Tencent Cloud function (`1412015296-dkb94fe5pb.ap-guangzhou.tencentscf.com`) that passes on the track interface of its Hualei (华磊) tenant unchanged; the tenant's own host is not shown.

## How it works

The adapter is the platform's ([hualei.ts](../gzyl/hualei.ts)) with the function as the tenant's host:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>` over HTTPS.
2. `retry`: the same read once more after a request fails to reach the function or hangs.

The function serves nothing else, so the tenant is `trackOnly`: the interface's no-row answer is
read as not found, without the `trackIndex.htm` page other tenants settle it with. The site's page
shows the same answer, for an order without scans too. Recognition asks the same lookup. No account,
key, cookie, CAPTCHA or browser is needed.

## Notes

- No Raydo Logistics parcel has been seen. The function answers an unknown number with the
  platform's own no-row reply; a found record is read in the layout the platform's other tenants
  give. Its own wordings have not been seen, so the shared wording rules stage the rows they read,
  and the rest keep no stage.
- Rows a partner abroad writes can come on its clock, which the record does not name, so every row
  keeps its wall clock.
- The site's page also shows the shipper's reference and who signed; neither is read.

## Limitations

- No number shape is known, so a delivery carrier's number in the record is not told from the
  forwarder's own and no delivery carrier is named.
- No delivery estimate or weight.
- The site serves its tracking page over plain HTTP only, and the page takes no number from its
  address, so there are no tracking links.

## Numbers

No public page shows one of its numbers or states their layout, so there is no rule and the corpus
holds no sample. Detection never offers the carrier: parcels reach it by an explicit carrier or a
universal provider's carrier name.

## Testing

Set `RAYDO_LOGISTICS_TRACKING_NUMBER` (and `RAYDO_LOGISTICS_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/raydo-logistics`.
