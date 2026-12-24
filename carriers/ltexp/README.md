# Letian Express

Tracks Letian Express (乐天国际速递, 乐天速递), a Shanghai cross-border shipper with lines to the
United States, Canada and Brazil, through the tracking box on its site, www.ltexp.com.cn.
ParcelPanel calls it Ltexp, and its logo reads L-Tian Exp.

## How it works

The home page's tracking box calls
`https://www.ltexp.com.cn/PostalTrack.ashx?method=GetCanadaPost&number=<waybill>` with
`X-Requested-With: XMLHttpRequest`. `direct` sends the same GET with no session, token or captcha.
A request that fails to reach the server gets one `retry` in the rest of the budget. The reply is
JSON the server labels text/html: the waybill with its rows in `cpInfo`, newest first, or exactly
`{"success":0,"cnmessage":"未查询到轨迹信息",…,"order_id":0}` for a waybill it does not hold. Any
other refusal is inconclusive.

The reply must name the whole waybill asked in `server_hawbcode`. The shipper's reference is never
told.

## Certificate

www.ltexp.com.cn still sends a certificate that has expired, which Node refuses. The adapter reads
the tracker through
[trustingExpiredCertificate](../../core/transport/expiredCertificate.ts) with that certificate's
SHA-256 fingerprint: it is trusted past its expiry for this host only, and only while its chain
otherwise reaches one of Node's roots. A renewed certificate verifies as usual. A different expired
certificate fails as a transport error until its fingerprint replaces the one in
[adapter.ts](adapter.ts). The weekly canary cannot read the front door, so it lists the carrier
without probing it.

## Notes

- Rows keep their wall clocks. The tracker states no zone, and its rows from the destination are
  on the destination's clock, so the adapter states no instant.
- Rows are worded in Chinese; the adapter shows the English its map gives a known wording.
- A US place ends with its ZIP code, which the adapter drops.
- The lookup names a parcel's numbers as the rtb56 platform does, which
  [YYPOST](../yypost/README.md) describes, and answers an unknown waybill in its words. As there,
  `channel_hawbcode` is the delivering network's number; one that repeats the shipper's reference is
  left out.
- The destination's arrival reads the same whether customs or the last-mile carrier comes next:
  in transit, not a hold.

## Limitations

- The delivering network's number comes without the network's name, so the result names none.
- The site opens the tracking box with no number in its address, so there is no tracking link.

## Numbers

The public sample is `LTEXP`, ten digits and `YQ`; ParcelPanel's page for it offered it to try. No
other carrier's rule takes the shape, so the rule is high.

## Testing

Set `LTEXP_TRACKING_NUMBER` (and `LTEXP_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/ltexp`.
