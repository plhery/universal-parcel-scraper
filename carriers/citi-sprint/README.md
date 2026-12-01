# Citi-Sprint

Citi-Sprint (Citi-Sprint Express Courier Services) is a Cape Town courier for same-day deliveries in the city
and national deliveries across South Africa. Its site is citisprint.co.za.

## Numbers

Its portal's waybill references open with a three-character prefix that each client account sets, followed by
the platform's reference, so no prefix points to Citi-Sprint. Its older paper waybills carry six pre-printed
digits, as the blank form on its waybills page shows. Neither layout is Citi-Sprint's alone, so there is no
rule.

## How it works

1. `direct`: one `GET https://api.portal.citisprint.co.za/tracking/shipments` with the reference in
   `tracking_reference` and Citi-Sprint's Ship Logic provider id, `39`, in `provider_id`, as its portal
   sends them. The portal's provider directory, `/providers?origin=portal.citisprint.co.za` on the same
   host, gives that id. It needs no cookie, token or key. The reader in
   [`shiplogic.ts`](../mte-xpress/shiplogic.ts), which [MTE Xpress](../mte-xpress/README.md) also uses,
   reads the reply.

- A reference the service does not know is HTTP 404 with the plain text `could not find shipment or
  parcel with reference {number}`. Only that text naming the reference asked is not found; another 404
  is inconclusive.
- The shipment must belong to provider 39 and carry the reference asked as its waybill reference or its
  six-character short reference.
- The tracking page on citisprint.co.za reads the same data through a WordPress proxy that answers an
  unknown number with HTTP 502, so the adapter asks the API host.

## Notes

- Scans, status codes, clocks and the fields left out are read as MTE Xpress's are: shipment-level scans
  only, without the operational events the portal hides, and each clock with its offset.

## Limitations

- No Citi-Sprint shipment is public. The found path rests on MTE Xpress's public sample moved to
  provider 39; the live check covers the request and the not-found answer.

## Links

The portal opens one shipment at `portal.citisprint.co.za/track?ref={number}`, and the site's tracking page at
`/tracking/?ref={number}`; the number is read from both.

## Testing

```sh
npm run test:carriers:live -- carriers/citi-sprint
```

`CITI_SPRINT_TRACKING_NUMBER`, set outside the repository, adds the found case;
`CITI_SPRINT_UNKNOWN_NUMBER` replaces the made-up number.
