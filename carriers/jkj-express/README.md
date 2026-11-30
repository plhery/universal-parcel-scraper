# JKJ Express

JKJ Express is a Johannesburg courier with road freight, airfreight and distribution across South
Africa. Its site is jkjexpress.co.za. It tracks waybills through its
[ParcelPerfect tracker](https://jkjexpress.pperfect.com/).

## How it works

1. `direct`: the adapter reads the public tenant code from `config/config.json` and asks the
   tenant's `Waybill.getEventData` service for one waybill, as the tracker does. Every visible scan
   must name that waybill. Clocks have no offset and are kept as local time.

[Primetime Express](../primetime-express/README.md) and the platform's other tenants run the same
tracker client, so the adapters share `parcelPerfect.ts` and its reading of stages. The only
not-found answer is the service's own "Event data not found." for the waybill; any other error, a
page or an incomplete reply is a failure.

## Notes

- No reply for a JKJ Express shipment has been seen. The parser, the found fixture and the
  wordings in `statuses.json` come from the ParcelPerfect replies of the other tenants; a wording
  none of them recorded goes to the shared rules.
- The tracker sends what is typed, upper-cased, with no mask, and no public page shows a waybill.
  The adapter takes five to twenty letters and digits. There is no detection rule, so the carrier
  is asked only when it is selected or a link names it.
- `jkjexpress.pperfect.com/?w=<waybill>` opens one waybill: the page stores the number and moves to
  its waybill view, whose address no longer holds it.

## Limitations

- Only the waybill number is asked. The parcel's own tracking sticker number is a separate search
  on the tracker and is not read.
- The recipient's name, the proof-of-delivery image, the service, the piece count and the
  references that the tracker's waybill view shows are not read.

## Testing

Set `JKJ_EXPRESS_TRACKING_NUMBER` and optionally `JKJ_EXPRESS_UNKNOWN_NUMBER` outside the
repository and run `npm run test:carriers:live -- carriers/jkj-express`.
