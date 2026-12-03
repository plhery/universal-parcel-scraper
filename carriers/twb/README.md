# TWB

TWB (伯聚世通) is a Shenzhen forwarder with its own lines to Europe and North America, express through
DHL, FedEx and UPS accounts, and warehouse dispatch. Its site, twbgo.com, tracks parcels on its tenant
of the ITDIDA platform, twbgo.itdida.com.

## How it works

1. `direct`: one `GET https://twbgo.itdida.com/itdida-api/queryTracks?no={number}`, the lookup the
   site's tracking page sends. It needs no cookie, token or browser.
2. `retry`: one more request when the first fails to reach the site or hangs.

The request, the not-found answer (`单号不存在`), the "too busy" rate limit and the reply's checks
are the platform's, in [`itdida.ts`](../whwdt/itdida.ts). No number layout is published, so the
adapter accepts what the lookup takes: 6 to 40 letters and digits.

## Notes

- The waybill names the destination country and, once the parcel is handed on, the onward
  carrier's number, which the result gives as the delivery tracking number. The customer's
  reference is not kept.
- Rows carry a wall clock with the zone field blank, so they keep `local_time` and a consumer
  dates them. Rows are staged by the shared wording rules; a row they do not read has no stage.

## Limitations

- No live sample is known: the found reply is read as the platform's layout, which other tenants
  show, and the tenant's own wordings have not been seen. The live check covers the endpoint and
  its not-found answer.
- The platform answers "too busy" to lookups that follow each other closely from one address, across
  its tenants; that answer is a rate limit.
- The result names no delivery carrier, only its number. No delivery estimate or weight.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The tracking page looks numbers up in place, so no address names one and the catalog gives no tracking link.

## Testing

Set `TWB_TRACKING_NUMBER` (and `TWB_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/twb`.
