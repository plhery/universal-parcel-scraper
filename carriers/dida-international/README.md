# DIDA International Logistics

DIDA International Logistics (嘀嗒国际物流, 深圳市嘀嗒国际物流有限公司), based in Shenzhen, ships business and
personal parcels from China to Japan as an agent of Sagawa, Yamato and Japan Post. Its site is dida-exp.com.
The adapter asks its tenant of the ITDIDA platform, dda.itdida.com, whose settings name the firm.

## How it works

1. `direct`: one `GET https://dda.itdida.com/itdida-api/queryTracks?no={number}`, the lookup behind the
   platform's tracking page. It needs no cookie, token or browser.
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

- The found reply is read as the platform's layout, which other tenants show: no parcel has been
  seen found, and the tenant's own wordings have not been seen. The live check covers the endpoint
  and its not-found answer.
- The platform answers "too busy" to lookups that follow each other closely from one address, across
  its tenants; that answer is a rate limit.
- The result names no delivery carrier, only its number. No delivery estimate or weight.

## Numbers

Its Sagawa line keeps one number from China to the door, which Sagawa's tracker also answers. No
public page shows one of its numbers or states their layout, so there is no rule and detection never
offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier name.

## Testing

Set `DIDA_INTERNATIONAL_TRACKING_NUMBER` (and `DIDA_INTERNATIONAL_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/dida-international`.
