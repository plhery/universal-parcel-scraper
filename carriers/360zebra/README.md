# 360 Zebra

360 Zebra (斑马物联网), based in Shanghai, runs cross-border lines, parcel forwarding and overseas warehouses,
including a line that takes parcels in at its warehouse in City of Industry, California, flies them from Los
Angeles and hands them to a Chinese courier after clearance. Its site is 360zebra.com.

## Numbers

Its numbers read `FWREZ` or `REVEZ` and eight digits on the public samples, so detection suggests it for those
layouts at low confidence (`360zebra-ez`) and recognition asks its tracking service.

## Retrieval

1. `direct`: `POST https://www.360zebra.com/Tracking/TrackingStatus?trackingNbrs={number}` with an empty body, as
   its tracking page sends it, with no cookie, token or CAPTCHA. The page loads a slider check but does not ask it
   before this request.
2. `retry`: the same request once more after a network failure.

The answer is HTML: a block that echoes the number and lists its rows newest first, or reads
没有找到这个跟踪号的结果 for a number it does not know, which is not found. A block for another number is
inconclusive.

## Clocks

The rows run on three clocks, and the page sorts them by the instants they stand for.

- Its own system's rows, at the warehouse and the final 包裹已送达, carry fractions of a second and are UTC: read
  so, that note follows the Chinese courier's delivery by about half an hour on both delivered samples, and the
  warehouse's rows fall in its working day.
- The line haul's milestones, under `[LAX, US]`, `[CN]` or the warehouse without a fraction, are typed to the
  minute and state no zone, so they keep their wall clocks.
- The Chinese courier's rows it relays, under a Chinese city or none, are read on China's clock.

## Wording

The Chinese courier's rows name couriers with their phones, a parcel point's address, who signed and where the
parcel was left, and add courtesies. The adapter keeps each row's place and sentence with all of these, less
one-time codes and the advice and courtesies that give no courier or phone (`zebraSentence`). Whoever took a
delivered parcel, where it was left, the courier with their phone, and the point it waits at with its code are
result fields too. A row is staged by its words without the people and phones (`zebraWording`). Yousheng, Superb
Express and RRS Logistics read the courier rows they relay the same way. The clearance row gives the number the
parcel gets for its last leg; it is left out of the wording and read as the delivery partner when detection
names its courier with high confidence.

Its own scans and the courier's deliveries are staged by `statuses.json`; the courier's other rows by the shared
wording rules.

## Links

The site sends a browser that asks for any language but Chinese to its English home page, which has no tracker,
so the catalog gives no tracking link or search page. A pasted link that carries the number as `trackingnbrs` on
its tracking page is still read.

## Testing

`npm run test:carriers:live -- carriers/360zebra` reads the first public sample, or `ZEBRA_360_TRACKING_NUMBER`
when set, and a made-up number, or `ZEBRA_360_UNKNOWN_NUMBER`, as not found.
