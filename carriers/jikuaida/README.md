# Jikuaida Logistics

Tracks shipments of Jikuaida Logistics (吉快达物流), based in Changsha, Hunan, which runs
cross-border e-commerce shipping and truckload and less-than-truckload freight within China. Its
site is jikuaida.com.

## How it works

Jikuaida runs a tenant of the Hualei (华磊) platform, whose track interface its site relays as
`jikuaida.com/selectTrack`. The adapter is the platform's ([hualei.ts](../gzyl/hualei.ts)) with
this path:

1. `direct`: one GET to `selectTrack?documentCode=<number>`, as the tracking page asks it.
2. `retry`: the same read once more after a request fails to reach the relay or hangs.

The site relays no `trackIndex.htm` page, so the tenant is `trackOnly`: the interface's no-row
answer is read as not found. No account, key, cookie, CAPTCHA or browser is needed.

## Notes

- The relay answers an unknown number with one record that echoes the number as its reference and
  leaves every other field empty, which the platform's reader takes as not found.
- No Jikuaida parcel has been seen. A found record is read in the layout the platform's other
  tenants give; its own wordings have not been seen, so the shared wording rules stage the rows
  they read, and the rest keep no stage.
- Rows a partner abroad writes can come on its clock, which the record does not name, so every row
  keeps its wall clock.
- The page shows the signatory and the shipper's reference; neither is kept.

## Limitations

- A delivery carrier's number in the record is not told from the firm's own and no delivery carrier
  is named.
- No delivery estimate or weight.

## Numbers

No public page shows one of its numbers, so there is no rule. Numbers reach Jikuaida by an explicit
carrier or a universal provider's carrier name.

## Links

Tracking links carry the number as `nums` on its `track.html` page.

## Testing

Set `JIKUAIDA_TRACKING_NUMBER` (and `JIKUAIDA_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/jikuaida`.
