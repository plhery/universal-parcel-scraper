# UrgentGo Courier

UrgentGo Courier is a South African courier for same-day deliveries in Gauteng and the other metros and overnight deliveries nationwide. Its site is urgentgocourier.co.za. It tracks shipments on its portal on Ship Logic, the courier
software [Internet Express](../internet-express/README.md) and [MTE Xpress](../mte-xpress/README.md) track on.

## How it works

1. `direct`: one `GET https://api.portal.urgentgocourier.co.za/tracking/shipments` with the reference in
   `tracking_reference` and UrgentGo's Ship Logic provider id, `77`, in `provider_id`, as the
   portal sends them. The portal's provider directory, `/providers?origin=portal.urgentgocourier.co.za` on the same
   host, gives that id. It needs no cookie, token or key. The reader in
   [`shiplogic.ts`](../mte-xpress/shiplogic.ts) reads the reply.

- A reference the service does not know is HTTP 404 with the plain text `could not find shipment
  or parcel with reference {number}`. Only that text naming the reference asked is not found;
  another 404 is inconclusive.
- The shipment must belong to provider 77 and carry the reference asked as its waybill
  reference or its six-character short reference.

## Notes

- Scans, status codes, clocks and the fields left out are read as MTE Xpress's are: shipment-level
  scans only, without the operational events the portal hides, and each clock with its offset.

## Limitations

- No UrgentGo waybill is public. The found path rests on MTE Xpress's public sample moved to provider
  77; the live check covers the request and the not-found answer.

## Numbers

No public page shows a UrgentGo waybill, so there is no rule. Detection never offers the carrier: parcels
reach it by an explicit carrier or a link to its portal.

## Links

The portal opens one shipment at `portal.urgentgocourier.co.za/track?ref={number}`; the number is read from it.

## Testing

```sh
npm run test:carriers:live -- carriers/urgentgo-courier
```

`URGENTGO_COURIER_TRACKING_NUMBER`, set outside the repository, adds the found case;
`URGENTGO_COURIER_UNKNOWN_NUMBER` replaces the made-up number.
