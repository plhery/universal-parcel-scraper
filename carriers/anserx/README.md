# AnserX

AnserX (斑头雁国际物流) is a Shenzhen cross-border logistics company with dedicated lines from
China. It flies parcels to the destination, clears them and hands them to a carrier there,
whose number it records as the delivery number (派送单号). Tracked through the lookup its
tracking page makes.

## How it works

1. `direct`: one `GET https://oms.anserx.com/client/cs/anserxWebsite/tracking/getTrackInfo`
   with `nos={number}` and `internalFlag=0`, the request the tracking page on `oms.anserx.com`
   makes. It needs no cookie, token, CAPTCHA or browser.
2. `retry`: a lookup that fails to reach the service, or hangs, runs once more within the
   budget. The first try gets half of the budget.

- The JSON reply lists the shipments found, each with its scans newest first. A number the
  tracker does not know leaves the list empty and counts as abnormal, which is not found.
- An envelope with another `code` than 0 is the service's own failure, not an answer about the
  parcel. A 404 is a moved route.
- The tracker matches numbers in any case. The shipment and each of its scans must carry the
  number asked.
- Recognition makes the same request.

## Computed steps

From the airline on, the tracker computes the steps of a BTY parcel: each stands a whole number of hundredths
of a day (864 seconds) after the one before it, to the second, whatever the country, down to the delivery round
and the delivery. No delivery number comes with them and no scan of a delivering carrier, and reviews of
AnserX tell of parcels shown as delivered that never came. The adapter keeps the order and the warehouse's scans and
answers with the rest as `planned_events` ([`plan.ts`](plan.ts)). A delivering carrier's scan the tracker relays stays,
and so does a history whose clocks were entered by hand. The parcels of [Dora Gate](../dora-gate/README.md), on
the same tracker, are scanned and lose nothing. A provider's copies lose the computed rows too.

## Notes

- AnserX's own scans are on Beijing time, the scans abroad too, although the tracking page says
  each is the time where the scan happened. Each scan also carries the moment it was entered,
  on Beijing time: read on Mexico's clock, Mexican delivery scans would have been entered hours
  before they happened, while on Beijing's every scan comes before its entry.
- A delivering carrier's scan relayed as it is (`trackingType` 1, without a code) is on that
  carrier's clock: in [Dora Gate](../dora-gate/README.md)'s sample, USPS's delivery "at 11:33 am"
  is relayed as 11:33. It keeps its wall clock without an offset. One feed, which opens its
  wordings with their places, is on Beijing time instead; that README says why.
- A scan's description is its English wording, or its Chinese one when the English is empty.
  The `trackingCode` (`BTY_LASTMILE_DELIVERED`) stages it. The clearance code's English says
  export customs while its Chinese says import clearance at destination, where it is placed;
  either way the parcel is back in transit.
- Delivery scans name the town, a full-width comma and a postcode: both are the scan's place,
  "Puebla, 72000". Scans in a country's network name only its code. Some US scans name only "US"
  and open their wording with the town and ZIP code or the state ("Springfield,00000,Delivered"):
  the adapter moves these into the place, before "US".
- The delivery number becomes `delivery_tracking_number`, without the ZIP code a USPS routing
  barcode opens with. The reply has fields for AnserX's channel and supplier codes but no
  carrier name, so there is no `delivery_carrier`, and the hand-off goes by the number's own
  rules.
- The reply also carries the customer's account code and order reference, which the adapter
  does not keep.

## Limitations

- No ETA, weight or service.
- The adapter takes only the layout below.

## Numbers

AnserX's numbers are `BTY`, `CN`, ten digits and `YQ`, seen in an address of AnserX's own
tracker and in reviews. The tracker calls these BTY numbers its own, so rule `anserx-1` claims the layout
with high confidence. Delivery carriers' numbers stay with their carrier. A waybill typed
with BYTCN, or with an O for a zero, is read as printed
([`letterSlips.ts`](../../core/detection/letterSlips.ts)): BYT's own numbers go on with digits.

## Links

The tracker on `oms.anserx.com` reads the numbers it shows from `nos` on `/tracking`,
separated by commas, and the home page's search opens that address, so
`oms.anserx.com/tracking?nos={number}` opens one parcel.

## Testing

`npm run test:carriers:live -- carriers/anserx`, with `ANSERX_TRACKING_NUMBER` and optionally
`ANSERX_UNKNOWN_NUMBER` set outside the repository.
