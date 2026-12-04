Replies of Chijie Cross-border's LinkL tracker at `cjkj.linkl.com.cn`. `key.json` is the session-key answer of
`GET /api/whosyourdaddy` and `not-found.json` the sealed answer of `POST /api/lmsservice/lmsWaybill/queryTracks` for an
invented number, both as the tracker gave them; opened, the latter is the number's entry with no waybill and no rows.
No Chijie waybill has been seen found under a public number, so `found-synthetic.json` is synthetic: opened results in
the fields the tracking page's script `https://cjkj.linkl.com.cn/tracking/js/result.20261110.js` reads (`no`,
`waybill.waybillNo`, `.trackNo`, `.status`, `.info`, `.recipient.countryCode`, `trackItems[].time`, `.location`,
`.description`, `.status`), with invented values. The tests seal it with the session key.
