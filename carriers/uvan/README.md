# UVAN

UVAN (宇环国际物流, Shenzhen Yuhuan International Logistics) is a Shenzhen forwarder founded in 2008,
running air and sea lines from China to the United States, Europe and Japan and passing parcels to
express carriers. Its former site uvan56.com is down. Tracked through the guest lookup of its
tenant `uvan` on the ITDIDA platform.

## How it works

1. `direct`: one `GET https://uvan.itdida.com/itdida-api/queryTracks?no={number}`, the lookup
   behind the platform's tracking page. It needs no cookie, token or browser.
2. `retry`: one more request when the first fails to reach the site or hangs.

The request, the not-found answer (`单号不存在`), the "too busy" rate limit and the reply's checks
are the platform's, in [`itdida.ts`](../whwdt/itdida.ts). UVAN publishes no number layout, so the
adapter accepts what the lookup takes: 6 to 40 letters and digits.

## Notes

- The waybill names the destination country and, once the parcel is handed on, the onward
  carrier's number, which the result gives as the delivery tracking number. The customer's
  reference is not kept.
- Rows carry a wall clock with the zone field blank, so they keep `local_time` and a consumer
  dates them.
- Rows are staged by the shared wording rules, which read the onward carriers' scans. A row they
  do not read has no stage.

## Limitations

- The found reply is read as the platform's layout, which other tenants show: no UVAN parcel has
  been seen found, and UVAN's own wordings have not been seen. The live check covers the endpoint
  and its not-found answer.
- The result names no delivery carrier, only its number.
- No delivery estimate or weight.

## Numbers

No public page shows a UVAN number, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name. The tests use
made-up numbers.

## Links

The platform's tracking page takes the number in its form, so no address opens one parcel.

## Testing

`UVAN_TRACKING_NUMBER=… UVAN_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/uvan`
