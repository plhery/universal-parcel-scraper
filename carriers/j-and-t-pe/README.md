# J&T Express Peru

J&T Express Peru is J&T Express's parcel network in Peru, run by J&T Express Peru S.A.C., with its own site and tracker.
Tracked through the lookup its tracking page makes, on the host of [J&T Express Colombia](../j-and-t-co/README.md), whose
[module](../j-and-t-co/official.ts) makes the request and reads the reply.

## How it works

1. `direct`: one `GET https://official.jtexpress.co/official/logisticsTracking/v3/getDetailByWaybillNo` with the waybill,
   the last four digits of the recipient's or sender's phone and the page's signed headers, whose `country` is `PE`.
2. `retry`: the same lookup once more after a request that does not reach the site or times out.

The digits, the signature, the refusals and the reading of a reply are J&T Express Colombia's; see its README.

## Limitations

- No ETA or weight.
- A lookup needs the phone digits.
- A history longer than 100 scans keeps the newest 100.

## Numbers

Its waybills are `JPE` and twelve digits: the lookup checks the layout before the digits, and refuses the waybills of
J&T's other networks, Colombia's included.

## Links

The tracking page opens the number in its `q` parameter, then asks for the phone digits.

## Testing

`npm run test:carriers:live -- carriers/j-and-t-pe`, with `J_AND_T_PE_TRACKING_NUMBER` and `J_AND_T_PE_PHONE_DIGITS` set
outside the repository.
