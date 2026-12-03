# CARRY FLAP fixtures

Replies of `api.carry-flap.com/v3/historyStatusInfo/getDataList`, the service the tracker at
[tracking.carry-flap.com](https://tracking.carry-flap.com/#/home) asks.

- `found.json`: synthetic, in the layout the tracker's script
  ([chunk-66128fe3.f439be90.js](https://tracking.carry-flap.com/static/js/chunk-66128fe3.f439be90.js)) reads: a row
  per number with its statuses' codes, times and offices. Its codes come from the tracker's customer status list,
  `api.carry-flap.com/v3/invoiceStatus/getStatusList?courierShowFlg=&customerShowFlg=1`, but `courier_check`, an
  invented code the list does not name, which the page hides.
- `not-found.json`: the tracker's reply for `999900000017`, an invented number.
