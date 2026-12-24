# AUOD

AUOD (澳德物流, auodexpress.com) takes parcels in at its Sydney warehouse, flies them to China, clears them through a
Chinese port and hands them to a courier there, YTO on the public sample. Tracked through the API of the waybill
search on its site.

## How it works

1. `direct`: `GET https://sys-new-api.auodexpress.com/api/auth/getToken?guid=user-{uuid}` gives a signing token for a
   new visitor, then `POST …/api/tms/userSys/client/getRouterList` with `{"wayBillCode":"{number}"}` and the page's
   `timestamp`, `nonce`, `guid` and `signature` headers. No cookie or account.
2. `retry`: one more lookup when the first fails to reach the API or hangs. The first gets half of the budget.

- `{"result":false,"msg":"运单不存在"}` is the tracker's answer for a waybill it does not know, which is not found.
  Another refusal, or one with a status code the page treats as a lapsed session, is inconclusive. HTML is a
  browser check or a changed route, and a non-200 reply is a moved route or a request the API refuses.
- A reply that names another waybill is inconclusive.

## Notes

- The signature is the upper-case MD5 of the sorted characters of the clock, the nonce, the visitor's id, its token
  and the body, as the page computes it. The API answers unsigned requests too; the adapter signs anyway, so a check
  it starts enforcing reads as a refusal rather than as an unknown waybill.
- The visitor's id is `user-` and a random UUID, as the page makes one for each browser; the adapter makes one for
  each lookup and keeps nothing.
- Rows are a text and a wall clock without a zone. AUOD's own rows (Sydney warehouse, flight, clearance) keep the
  wall clock alone: the tracker's token expiry runs on China time while those scans happen in Sydney, so their zone
  is unknown. The courier's rows relayed after clearance (`您的快件…`, `【…】…`) are dated on China's clock.
- The clearance row repeats its clock after the text (`清关中-…`); the adapter drops it.
- The waybill's courier in China and its number become the delivery carrier and the delivery tracking number when
  the tracker names one courier and that courier's rules offer the number.
- Collectors, couriers, phones and hotlines are taken out of the relayed rows. The courier of the round with their
  phone, who signed and the point that holds the parcel go in their own fields. The weights in the waybill disagree
  and carry no unit, so they are not read, nor are the recipient's province, city and district, which came empty.
  `statuses.json` records each text with its places as ellipses.

## Limitations

- No public sample shows a courier in China other than YTO, a delivered parcel or a return.
- No delivery estimate, service name, sender or recipient.

## Numbers

The sample is B and ten digits, a shape other carriers' rules take, so detection does not name AUOD, and the adapter
answers explicit selection for any waybill of 6 to 30 letters and digits. The sample and its source are in
[`numbers.json`](numbers.json).

## Links

`www.auodexpress.com/user.html#/way-search/{number}` opens the waybill on the site's search.

## Testing

`npm run test:carriers:live -- carriers/auod` tracks the public sample, or the number in `AUOD_TRACKING_NUMBER`, and
checks an invented waybill, or the one in `AUOD_UNKNOWN_NUMBER`, reads as not found.
