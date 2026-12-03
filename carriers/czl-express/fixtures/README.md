# CZL Express fixtures

`not-found.json` is the reply of `tms-go.czl.net/api/tms/track-search`, the relay the tracker at
[exp.czl.net/track](https://exp.czl.net/track) asks, for `CZ0000000001`, an invented number.

No public number is known. The tests read a found record from the Hualei platform's shared synthetic
reply, [`../../gzyl/fixtures/track.json`](../../gzyl/fixtures/README.md), in the layout the tracker's
script ([9564-c0812295cdca2e62.js](https://tms-go.czl.net/_next/static/chunks/9564-c0812295cdca2e62.js))
reads: `ack`, then `data`, a record per number with its `trackingNumber` and `trackDetails` rows.
