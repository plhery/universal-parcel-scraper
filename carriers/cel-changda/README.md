# CEL Changda

CEL Changda (畅达), run by Hunchun Changda E-commerce and its Shenzhen arm, carries online orders from
China to Russia, with customs clearance and warehouses in Russia. Its tracker on tms.celdt.cn runs on
the rtb56 platform, whose webservice this adapter asks.

## How it works

1. `direct`: one GET to `webservice/Service.ashx` on `tms.celdt.cn` over HTTPS (`method=track`,
   `param` the JSON of the query, `key` the Base64 of that text's MD5 in hexadecimal), which
   answers JSONP with one entry per parcel and its scans, newest first. An unknown number gets
   `success` 0 and "No query to track information", the only not-found.
2. `retry`: the same request once more after it fails to reach the tracker or hangs.

The request and the reply's checks are the platform's, in [`rtb56.ts`](../yypost/rtb56.ts). The
webservice needs no session, cookie, account or referring page, and none of the image code the
tracking page sometimes asks for. Recognition asks the same lookup.

## Notes

- No CEL Changda parcel has been seen. The tracker answers an unknown number with the platform's
  own reply, and a found entry is read in the layout the platform's other tenants give. Its own
  wordings and codes have not been seen, so the status map holds none: the shared wording rules
  stage the scans they read, and the rest keep no stage. Scan codes are not read.
- The adapter reads only the entry whose waybill (`server_hawbcode`) is the whole number asked. No
  number shape is known, so it asks any number of six to forty letters and digits with a digit.
- Every scan keeps its wall clock. Some tenants of the platform state China's offset on scans
  abroad too, and CEL Changda's offsets have not been seen.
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

Its tracker looks numbers up by posting its form, so no address names one.

## Testing

`CEL_CHANGDA_TRACKING_NUMBER=… CEL_CHANGDA_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/cel-changda`
