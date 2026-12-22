# Xiangcheng International Logistics

Xiangcheng International Logistics (上海湘诚国际物流有限公司, 湘诚国际) is a Shanghai forwarder. Its
site xcexp.cn tracks parcels through its own host on the rtb56 platform, whose webservice this
adapter asks.

## How it works

1. `direct`: one GET to `webservice/Service.ashx` on `xd.xcexp.cn` over HTTPS (`method=track`,
   `param` the JSON of the query, `key` the Base64 of that text's MD5 in hexadecimal), which
   answers JSONP with one entry per parcel and its scans, newest first. An unknown number gets
   `success` 0 and "No query to track information", the only not-found.
2. `retry`: the same request once more after it fails to reach the tracker or hangs.

The request and the reply's checks are the platform's, in [`rtb56.ts`](../yypost/rtb56.ts). The
webservice needs no session, cookie, account or referring page. Recognition asks the same lookup.

## Notes

- No Xiangcheng parcel has been seen. The tracker answers an unknown number with the platform's
  own reply, and a found entry is read in the layout the platform's other tenants give. Its own
  wordings and codes have not been seen, so the status map holds none: the shared wording rules
  stage the scans they read, and the rest keep no stage. Scan codes are not read.
- The adapter reads only the entry whose waybill (`server_hawbcode`) is the whole number asked. No
  number shape is known, so it asks any number of six to forty letters and digits with a digit.
- Every scan keeps its wall clock. Some tenants of the platform state China's offset on scans
  abroad too, and Xiangcheng's offsets have not been seen.
- `channel_hawbcode` is given as the delivering network's number, without naming the network.
- Who signed is `signed_by` once the parcel is delivered, and places keep their postcodes. The
  merchant's reference and the proof of delivery are never read.

## Limitations

- No delivery estimate, weight or service name, no instants, and no delivery carrier.

## Numbers

No public page shows one of its numbers, so there is no rule and the corpus holds no sample.
Detection never offers the carrier: parcels reach it by an explicit carrier or a universal
provider's carrier name.

## Links

The site's `search_order.aspx?trackNumber=` opens one number.

## Testing

`XIANGCHENG_TRACKING_NUMBER=… XIANGCHENG_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/xiangcheng`
