Replies of Blue Leopard's LinkL tracker at `lby.linkl.com.cn`. `key.json` is the session-key answer of
`GET /api/whosyourdaddy` and `not-found.json` the sealed answer of `POST /api/lmsservice/lmsWaybill/queryTracks` for an
invented number, both as the tracker gave them; opened, the latter is the number's entry with no waybill and no rows. No
Blue Leopard waybill has been seen found under a public number, so `found-synthetic.json` is synthetic: opened results in
the fields the tracking page's script `https://lby.linkl.com.cn/tracking/js/result.20261110.js` reads (the same script every LinkL
tenant serves), with invented values. The tests seal it with the session key.
