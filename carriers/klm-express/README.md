# KLM Express Logistics

KLM Express Logistics is an express courier in northern KwaZulu-Natal (Zululand). It makes same-day, next-day and economy deliveries there and reaches the rest of South Africa through national partners. Its site is klmexpress.co.za. It tracks shipments on its portal on Ship Logic, the courier
software [Internet Express](../internet-express/README.md) and [MTE Xpress](../mte-xpress/README.md) track on.

## How it works

1. `direct`: one `GET https://api.portal.klmexpress.co.za/tracking/shipments` with the reference in
   `tracking_reference` and KLM Express's Ship Logic provider id, `19`, in `provider_id`, as the
   portal sends them. The portal's provider directory, `/providers?origin=portal.klmexpress.co.za` on the same
   host, gives that id. It needs no cookie, token or key. The reader in
   [`shiplogic.ts`](../mte-xpress/shiplogic.ts) reads the reply.

- A reference the service does not know is HTTP 404 with the plain text `could not find shipment
  or parcel with reference {number}`. Only that text naming the reference asked is not found;
  another 404 is inconclusive.
- The shipment must belong to provider 19 and carry the reference asked as its waybill
  reference or its six-character short reference.

## Notes

- Scans, status codes, clocks and the fields left out are read as MTE Xpress's are: shipment-level
  scans only, without the operational events the portal hides, and each clock with its offset.

## Limitations

- No KLM Express waybill is public. The found path rests on MTE Xpress's public sample moved to provider
  19; the live check covers the request and the not-found answer.

## Numbers

No public page shows a KLM Express waybill, so there is no rule. Detection never offers the carrier: parcels
reach it by an explicit carrier or a link to its portal.

## Links

The portal opens one shipment at `portal.klmexpress.co.za/track?ref={number}`; the number is read from it.

## Testing

```sh
npm run test:carriers:live -- carriers/klm-express
```

`KLM_EXPRESS_TRACKING_NUMBER`, set outside the repository, adds the found case;
`KLM_EXPRESS_UNKNOWN_NUMBER` replaces the made-up number.
