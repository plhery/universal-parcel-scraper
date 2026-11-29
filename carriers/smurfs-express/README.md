# Smurf's Express

Tracks the waybills of Smurf's Express (深圳蓝精灵速递有限公司), a Shenzhen agent for DHL, FedEx, UPS and other
express carriers, through its own tracker.

## How it works

1. `direct`: one bounded `POST http://track.smurfsexpress.com/freight/?api=track` with the JSON the tracking page
   sends for one number (`trackNumber`, `trackNumbers`). It needs no account, cookie or CAPTCHA.
2. `retry`: a read that fails to reach the tracker, or hangs, gets one more inside the budget.

HTTP recognition uses the same lookup, for numbers in the waybill layout the sample shows.

## Notes

- The tracker is plain HTTP: its HTTPS certificate has expired, and the catalog lists it among the plain-HTTP front
  doors, so it has no canary URL or portal link.
- `data.returnDatas` holds one answer, bound to the number by `trackNumber`. A known number has its record in
  `track` and its scans in `items`, newest first. The tracker answers an unknown number with `statusCode` error and
  "单号系统中不存在" (not in the system); only that message is not found. `ok: false` means the page could not reach
  its tracking service.
- The tracker answers the express carrier's number with the same record. `track` names the waybill and that number;
  the partner is named only when its own rules claim the number whole at high confidence. FedEx's twelve digits are
  not claimed, so a FedEx parcel names no partner.
- Smurf's Express writes its own scans in Shenzhen on Beijing's clock. The express carrier's scans abroad end in a
  country code and keep their station's wall clock: a country of one clock dates them, and the facade dates a
  station in the United States by its place.
- Scans are in Chinese. They are staged by the wording map; a scan the map does not know takes the record's
  `trackstatusSid`, which names a status only for 200 (签收, delivered) so far.

## Limitations

- One waybill layout is known, from one sample: `LP` and eight digits. Detection offers Smurf's Express for it at
  low confidence, beside GLS Italy and TNT Italy.
- The tracker's scans are in Chinese only.

## Testing

`npm run test:carriers:live -- carriers/smurfs-express`

The live test reads the public sample in `numbers.json` unless `SMURFS_EXPRESS_TRACKING_NUMBER` names another.
