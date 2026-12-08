# RIST Transport

Tracks RIST Transport's shipments by PRO number.

RIST Transport is a less-than-truckload and truckload carrier in Phelps, New York, serving the
Northeast. Its site is risttransport.com, which links this tracker; the tracker's pages carry its name.

## How it works

RIST Transport's tracker is its tenant of FACTS, Carrier Logistics' freight system, under
`tracking.carrierlogistics.com/scripts/hwep.pol/`. The adapter is the platform's
([facts.ts](../moran-transportation/facts.ts)), which [Moran Transportation](../moran-transportation/README.md)
also uses, with this carrier's path:

1. `direct`: one GET of the open XML trace `protracexml.htm?pronum=<number>`.

The reply must repeat the PRO. The trace's `Invalid pronumber <number>` message means no shipment
only when it names the requested number. The tracker drops a number's leading zeros and answers the
shorter PRO, which is another shipment, so that reply is not read. No account, key, cookie, CAPTCHA or
browser is needed.

## Notes

- No RIST Transport shipment has been seen. The tenant answers an unknown number with the platform's
  absence message, which the shared reader reads unchanged; a found trace is read in the layout
  Moran Transportation's gives. Its own row wordings have not been seen, so the platform's wordings
  and the shared wording rules stage the rows they read, and the rest keep no stage. The trace's
  delivery flag settles delivery.
- The trace states no time zone, so every row keeps its wall clock.
- The platform also has a RIST-titled `rist.pol` tenant. The carrier's site links `hwep.pol`, so the
  adapter reads that one.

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

Set `RIST_TRANSPORT_TRACKING_NUMBER` (and `RIST_TRANSPORT_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/rist-transport`.
