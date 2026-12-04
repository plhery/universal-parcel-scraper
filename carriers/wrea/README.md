# WREA

Tracks shipments of WREA LLC, a forwarder between China and the United States. The search box on
its site, marveadise.com, asks a JSON lookup on `redirecturl.runbu-elenxs.com`.

## How it works

1. `direct`: one GET to `api/Tracking/GetTracking` with the number as `trackingNumber`, which
   answers JSON: `status` 1 and `datas`, one entry per parcel with its status, countries,
   last-mile number and scans. An unknown number gets `status` 1 and an empty `datas`, which the
   page shows as "系统中暂无该单号"; that is the only not-found.
2. `retry`: the same request once more after it fails to reach the tracker or hangs.

The lookup needs no session, cookie, account or referring page. Recognition asks the same lookup.

## Notes

- No WREA parcel has been seen. A found entry is read in the layout the page's script reads
  (`tracking_number`, `origin`, `destination`, `status`, `last_mile.tracking_number`, and
  `events` of `latestInfo` at `currentTime`). Its wordings have not been seen, so the status map
  holds none: the shared wording rules stage the scans they read, and the parcel's status wording
  stands in when they read none.
- The adapter reads only the entry whose `tracking_number` is the whole number asked, and asks one
  number at a time although the lookup takes several separated by commas. No number shape is
  known, so it asks any number of six to forty letters and digits with a digit.
- A scan keeps its wall clock unless it states an offset: the scans' zone is not known.
- Any other `status` is a failed lookup, never not found.
- `last_mile.tracking_number` is given as the delivering network's number, without naming the
  network.

## Limitations

- No delivery estimate, places, weight or service name, and no delivery carrier.

## Numbers

No public page shows a WREA number, so there is no rule and the corpus holds no sample.
Detection never offers the carrier: parcels reach it by an explicit carrier or a universal
provider's carrier name.

## Links

The page reads no number from its address, so the tracking link opens the site's search box.

## Testing

Set `WREA_TRACKING_NUMBER` (and `WREA_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/wrea`.
