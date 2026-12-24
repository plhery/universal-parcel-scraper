# Shianda Express

Shianda Express (时安达速递, GOEX) is an Auckland courier of parcels from New Zealand to China; its site asks
senders to upload the recipient's identity card for Chinese customs. Its site is www.goex.co.nz.

## How it works

The site's tracking page asks the company's GInfo (Emmis) server on the same host, read by the shared client in
[ginfo.ts](../hgd/ginfo.ts) with this carrier's host:

1. `direct`: one GET to `cgi-bin/GInfo.dll?MfcISAPICommand=EmsApiTrack&cno=<number>` over HTTPS, with the
   tracking page as the referring page. A found waybill comes back as its summary and rows; `-102` is the answer
   for a number the server holds nothing under, the only not-found.
2. `retry`: the same request once more after it fails to reach the server or hangs.

No account, key, cookie, CAPTCHA or browser is needed. Recognition asks the same lookup.

## Notes

- The tracking page posts the number to the server's JSON form (`?EmsApiTrack` with `ntype=10000`), which gives
  the same `-102` for an unknown number. The adapter asks the platform's record instead and reads it only when its
  waybill is the whole number asked.
- Its own rows are short Chinese sentences, from the order to customs. After customs the record relays the Chinese
  courier's rows whole, with the courier's name and phone, the recipient and the depot's numbers. A scan leaves these
  out as for Stone New Zealand, whose rows are the same couriers', and the courier and who took the parcel are
  result fields. The status map holds no wording: the shared wording rules stage the rows they read, and the rest
  keep no stage.
- The record names the Chinese courier by kuaidi100's code in `TRANSKIND` and its waybill in `TRANS_NBR`. Yunda,
  `KD100-yunda`, is named as the delivery carrier when its rules take that waybill; no other code has been seen.
- The server's pages are GB and its replies UTF-8, so a reply is read as UTF-8 when its bytes are, else as GB.
- Rows keep their wall clocks with no instant: the record names no zone, and a parcel's rows run from New
  Zealand to China.

## Limitations

- No number shape is known, so any waybill of seven to thirty letters and digits with a digit is asked.
- No delivery estimate.

## Numbers

kuaidi100's page for the carrier gives a number as the example to type, which Shianda's tracker answers. One
number does not show a layout, so there is no rule and detection never offers the carrier: parcels reach it by
an explicit carrier or a universal provider's carrier name.

## Links

The server's `EmmisTrack` page with the number in `cno` opens one waybill and reads as a Shianda Express link.

## Testing

Run `npm run test:carriers:live -- carriers/goex`. The history check reads the public sample unless
`GOEX_TRACKING_NUMBER` names another number, and `GOEX_UNKNOWN_NUMBER` replaces the made-up not-found number.
