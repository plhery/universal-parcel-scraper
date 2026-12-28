# EMS

Express Mail Service items, tracked through the [EMS Cooperative](https://www.ems.post/en/global-network/tracking)
public tracker shared by national EMS operators. Only checksum-valid `E`-prefixed S10 numbers are
accepted. Ordinary postal items (e.g. `LZ…CN`) belong to the national operator, such as
[`china-post`](../china-post/README.md).

## How it works

1. `direct`: one anonymous GET to `https://items.ems.post/api/publicTracking/track?language=EN&itemId={number}`
   with an ordinary browser User-Agent. No cookies, bootstrap or CAPTCHA. 15 s deadline (or the
   router's budget), 1 MB cap, caller cancellation. No local retry; the host router handles fallback.

## Notes

- Selected only when the user picks EMS or pastes an `items.ems.post` link. There is no bare-number
  rule: EMS S10 numbers are shared with China Post, La Poste and other operators, and a second
  high-confidence rule would compete with them.
- The parser reads only the `.result-table` with id `table-{number}` and checks its three column
  headers. The echoed input field is not proof of identity.
- Not-found is the exact `There were no results found.` row inside HTTP 200. HTTP 404/410 means the
  endpoint is gone and raises a transport error, so routing never concludes the parcel is missing.
- `does not denote an EMS item.` raises `InputRequiredError`: the service is unsupported, not the
  parcel unknown.
- Times are local wall clocks with no zone. They remain in `local_time`, separate from instants. Legs
  can be in different zones, so the origin country's zone cannot resolve the whole journey: the facade
  dates a scan by the place it names.
- USPS's scans can name their place by a ZIP code alone (`12498`, `PCF - 33626`), and its center at JFK
  as `JAMAICA`. After an import at USPS's
  [International Service Center](https://live-usps.oversight.gov/sites/default/files/reports/2023-01/21-197-R22.pdf)
  in New York, Miami, Chicago or Los Angeles, the adapter dates a ZIP code's scan on its state's clock and
  writes `JAMAICA, NY`. A state on two clocks is left to the facade, which reads the scan by those around
  it. So are five digits before that import, on an item to another country or after an item sent back has
  left: they are an office or a postcode there.
- Rows arrive oldest first and are reversed rather than sorted, since clocks from different legs
  can't be compared.
- Statuses are an exact-wording map. Customs release and "Arrived at post office" are not delivery.
  A hold at the destination's import office names no reason, and customs have their own rows, so it
  stays in transit.
  Export cancellation is an exception, without implying a completed return.
  Unknown wording keeps the event with an unknown status.
- Exact duplicate rows are dropped; at most 100 events are returned.

## Limitations

- No ETA.
- The Cooperative history can omit the national operator's domestic scans.

## Testing

`npm run test:carriers:live -- carriers/ems` with `EMS_TRACKING_NUMBER` set to a
real EMS number (kept out of the repo).
