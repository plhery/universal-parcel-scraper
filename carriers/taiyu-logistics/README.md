# Taiyu Logistics

Tracks shipments of Taiyu Logistics (广州泰裕物流有限公司, TYL; its English pages say Guangzhou
Maxwell Logistics), a Guangzhou forwarder. Its site, www.ty-logis.com, is served over plain HTTP
only, and its tracking page asks the site's own `/open_api/` lookup.

## How it works

1. `direct`: one POST to `/open_api/` with the number as `order_num`, which answers JSON: `code`,
   `msg` and `data`, the parcel's scans. An unknown number gets `code` 1, "No query information
   available" and no scans, the only not-found.
2. `retry`: the same request once more after it fails to reach the tracker or hangs.

The lookup needs no session, cookie, account or referring page. Recognition asks the same lookup.

## Notes

- No Taiyu Logistics parcel has been seen. A found reply is read in the layout the page's script
  reads (`description` at `date_time`), and any `code` but 1 is read as the page reads it. Its
  wordings have not been seen, so the status map holds none: the shared wording rules stage the
  scans they read, and the rest keep no stage.
- The reply does not repeat the number, so it is read as the answer for the one number asked. A
  one-character number gets the not-found answer, so the lookup does not match parts of numbers.
  No number shape is known, so the adapter asks any number of six to forty letters and digits with
  a digit.
- `code` 1 with any other message is a failed lookup, never not found.
- A scan keeps its wall clock unless it states an offset: the scans' zone is not known.

## Limitations

- No places, delivery estimate, weight, service name, countries or delivery carrier.

## Numbers

No public page shows a Taiyu Logistics number, so there is no rule and the corpus holds no sample.
Detection never offers the carrier: parcels reach it by an explicit carrier or a universal
provider's carrier name.

## Links

The tracking page, `/物流查询` or `/en/wl-search`, reads the number from its `keys` parameter and
searches on load. Portal links use the English page over plain HTTP, and the weekly canary lists
the carrier instead of probing it.

## Testing

Set `TAIYU_LOGISTICS_TRACKING_NUMBER` (and `TAIYU_LOGISTICS_UNKNOWN_NUMBER` for the not-found
answer) outside the repository and run `npm run test:carriers:live -- carriers/taiyu-logistics`.
