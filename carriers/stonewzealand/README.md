# Stone New Zealand

Stone New Zealand (新西兰申通快递, NZSTO) is an Auckland parcel forwarder that ships to China: it sorts parcels in New
Zealand, clears them through Chinese customs and hands them to a Chinese courier, Yunda or YTO on the samples, for
delivery. Tracked through its own tracking server, a Neoman GInfo system on stonewzealand.com, which HGD, King
Delivery and Xinhongda also run.

## How it works

1. `direct`: one `GET http://www.stonewzealand.com/cgi-bin/GInfo.dll?MfcISAPICommand=EmsApiTrack&cno={number}`.
   It needs no cookie, token, account or browser. The reply is a return code on its first line, then the waybill's
   summary in `EMS_INFO` and its rows in `TRACK_DATA`, in GBK. The reader is shared with HGD in
   [`../hgd/ginfo.ts`](../hgd/ginfo.ts).
2. `retry`: one more request when the first fails to reach the server or hangs. The first gets half of the budget,
   so the retry fits in the rest.

- The site serves no HTTPS. Its form posts to the same server's `emmistrack` page.
- `-102` is the answer for a number the server holds nothing under, which is not found. Any other code but `100` is
  inconclusive, and a non-200 reply is a moved route. `TRCKING_NBR` must be the whole number asked.

## Notes

- Stone New Zealand's own rows name the country alone (新西兰, 中国) and are dated by their day, which they keep.
  The rows after customs are the Chinese courier's, relayed whole and named by facility; they are dated on China's
  clock.
- `TRANSKIND` names the Chinese courier and `TRANS_NBR` its waybill, which is reported as the delivery carrier's
  number when that courier's rules take it whole.
- The courier's rows name collectors and couriers with their mobiles, the recipient, the stations' phones and
  hotline notices. A row keeps its first sentence without them, and a pickup point keeps its kind without its
  name and address. The courier of the round with their mobile and the pickup point are result fields. A place
  drops the phone a station gives beside it. `SIGN` holds who signed, which is kept.
- `STATE` reads 3 for a parcel left at a pickup point as for one delivered, so the rows decide the stage.
- `DES` is the Chinese town the parcel goes to, which is `receiver_address`. `EMSKIND` holds a channel
  or shipper label and is not kept.

## Limitations

- No weight, delivery estimate, sender or recipient's name.
- A Chinese courier other than Yunda, YTO, STO or ZTO is not named as the delivery carrier.

## Numbers

The public samples are ST and eleven digits. Nothing documents that prefix as Stone New Zealand's own and other
carriers' rules take ST and digits, so detection does not offer it; the adapter answers explicit selection. The
samples and their source are in [`numbers.json`](numbers.json).

## Links

The search link is the home page, whose box takes tracking numbers, and the help link its contact page (联系我们), over
plain HTTP as the site serves no HTTPS.

## Testing

`npm run test:carriers:live -- carriers/stonewzealand` tracks the public sample, or the waybill in
`STONEWZEALAND_TRACKING_NUMBER`, and checks an invented waybill, or the one in `STONEWZEALAND_UNKNOWN_NUMBER`,
reads as not found.
