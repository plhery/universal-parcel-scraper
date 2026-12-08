# Diversified Transfer & Storage

Tracks Diversified Transfer & Storage's shipments by PRO number.

Diversified Transfer & Storage (DTS) is a refrigerated less-than-truckload carrier with terminals and
warehouses in Billings, Denver and Salt Lake City, serving the Western US since 1988. Its site is
dtsb.com, whose Track a Load link opens this tracker.

## How it works

Diversified Transfer & Storage's tracker is FACTS, Carrier Logistics' freight system, on its own host under
`tms.dtsb.com/scripts/cgiip.exe/WService=wsbroker1/`. The adapter is the platform's
([facts.ts](../moran-transportation/facts.ts)), which [Moran Transportation](../moran-transportation/README.md)
also uses, with this carrier's path:

1. `direct`: one GET of the open XML trace `protracexml.htm?pronum=<number>`.

The reply must repeat the PRO. The trace's `Invalid pronumber <number>` message means no shipment
only when it names the requested number. The tracker drops a number's leading zeros and answers the
shorter PRO, which is another shipment, so that reply is not read. No account, key, cookie, CAPTCHA or
browser is needed.

## Notes

- No Diversified Transfer & Storage shipment has been seen. The tenant answers an unknown number
  with the platform's absence message, which the shared reader reads unchanged; a found trace is
  read in the layout Moran Transportation's gives. Its own row wordings have not been seen, so the
  platform's wordings and the shared wording rules stage the rows they read, and the rest keep no
  stage. The trace's delivery flag settles delivery.
- The trace states no time zone, so every row keeps its wall clock.

## Limitations

- No number shape is known, so the adapter takes letters and digits with a digit.
- References, parties and signature details are not kept.

## Numbers

No public page shows one of its PRO numbers, so there is no rule and the corpus holds no sample.
Detection never offers the carrier: parcels reach it by an explicit carrier or a universal provider's
carrier name.

## Links

The tracker's shipment page opens a PRO number from its `wpro1` parameter, and its entry page
from `pronum`.

## Testing

Set `DIVERSIFIED_TRANSFER_STORAGE_TRACKING_NUMBER` (and `DIVERSIFIED_TRANSFER_STORAGE_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/diversified-transfer-storage`.
