# STG LTL

Tracks STG LTL's shipments by PRO number.

STG LTL is STG Logistics' less-than-truckload carrier, formerly Frontline Freight, carrying freight
to and from Southern California. Its tracker still carries the Frontline Freight name, so that
name counts as STG LTL's. Its site is stgltl.com.

## How it works

STG LTL's tracker is its tenant of FACTS, Carrier Logistics' freight system, under
`tracking.carrierlogistics.com/scripts/fro.pol/`. The adapter is the platform's
([facts.ts](../moran-transportation/facts.ts)), which [Moran Transportation](../moran-transportation/README.md)
also uses, with this carrier's path:

1. `direct`: one GET of the open XML trace `protracexml.htm?pronum=<number>`.

The reply must repeat the PRO. The trace's `Invalid pronumber <number>` message means no shipment
only when it names the requested number. The tracker drops a number's leading zeros and answers the
shorter PRO, which is another shipment, so that reply is not read. No account, key, cookie, CAPTCHA or
browser is needed.

## Notes

- No STG LTL shipment has been seen. The tenant answers an unknown number with the platform's
  absence message, which the shared reader reads unchanged; a found trace is read in the layout
  Moran Transportation's gives. Its own row wordings have not been seen, so the platform's wordings
  and the shared wording rules stage the rows they read, and the rest keep no stage. The trace's
  delivery flag settles delivery.
- The trace states no time zone and the carrier's terminals can sit in more than one, so every row
  keeps its wall clock.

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

Set `STG_LTL_TRACKING_NUMBER` (and `STG_LTL_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/stg-ltl`.
