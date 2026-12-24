# Purolator International

Purolator International is the US arm of Purolator, carrying shipments between the United States
and Canada. Its PuroPost parcels are handed to Canada Post for delivery. The adapter reads the
quick-track service behind its public tracker. It has no detection rule: its PuroPost numbers
have Canada Post's layout and its courier shipments carry Purolator PINs, which Purolator's own
rules already offer. It is filed by its name, as universal providers give it, or by hand.

## How it works

1. `direct`: the tracking form on purolatorinternational.com opens the TS2000 quick-track page on
   `purolator.ts2000.net`, whose script posts the number to
   `https://purolator.ts2000.net/quickTrack/List` as a single shipment search, without a cookie,
   key or CAPTCHA. The adapter sends the same JSON body.
2. `retry`: one more read when the first fails to connect or hangs. The first gets half of the
   budget.

## Notes

- `hasResult: false` with no waybill and no scans is the service's only not-found. Any other
  answer is read only when its waybill is the whole number asked. For a sixteen-digit number it
  holds nothing for, the service still marks the shipment as PuroPost, so that mark counts only
  on a found shipment.
- A scan has its day, its wall clock and sometimes a zone abbreviation such as `EST`. The scan's
  time takes the offset the abbreviation names; a clock without one stays a wall clock, as on the
  Canadian scans seen. Some scan dates carry the clock with its seconds, which are kept.
- The shipment status (`shipmentTrackingStatus`: created, web created, picked up, in transit,
  delivered) is what the page's status bar reads, recorded in [statuses.json](statuses.json). A
  scan further along, such as one out for delivery, sets the stage instead. Scans are staged by
  their recorded wording, then the shared rules.
- A PuroPost parcel (`isCanadaPost`) names Canada Post as its delivery partner, under the number
  the tracker's link to Canada Post's page carries, which is the number asked in those seen. The
  destination is then Canada. Canada Post's own scans can follow the delivery in the history.
- A courier shipment links Purolator's tracker under the same PIN. Purolator International's
  history already has Purolator's scans, so no partner is named for it.
- The product the tracker files the shipment under, such as PuroPost, is the service.
- Every scan repeats the consignee's name, which is the recipient, and `destination` gives their
  town, province and postcode. The name on a delivered shipment's proof of delivery becomes
  `signed_by`. Charges, references, weights, which come without a unit, and the proof-of-delivery
  image are not read.

## Limitations

- Older shipments drop out of the service and then answer as not found.
- A quick burst of lookups gets Cloudflare's check page with HTTP 429, read as a rate limit; it
  lifts within minutes. One lookup at a time passes.
- The service also takes shipper and consignee references and purchase orders; the adapter asks
  only by tracking number.

## Testing

Set `PUROLATOR_INTERNATIONAL_TRACKING_NUMBER` and optionally `PUROLATOR_INTERNATIONAL_UNKNOWN_NUMBER`
outside the repository, then run `npm run test:carriers:live -- carriers/purolator-international`.
