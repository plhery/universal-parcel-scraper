# Hechen Freight

Hechen Freight (浙江禾辰货运代理有限公司, HC) is a Zhejiang forwarder. Its site is zjhcexp.com, whose tracking page,
`www.zjhcexp.com:8080/track.html`, is the guest tracker of Niumai's (牛迈网络) 国际快递助手 order system. The adapter
uses the shared reader in [ywycgj/niumai.ts](../ywycgj/niumai.ts), whose README describes the reply.

## How it works

1. `direct`: one `GET http://47.111.153.161:3000/api/traces/{number}`, the request the tracking page makes. The API
   base is the one the page's `app/common/config.js` names.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- Code 101 (对象不存在) is the answer for a number the firm does not hold.
- The site, the tracking page and the API answer over plain HTTP only.

## Limitations

- No Hechen Freight parcel has been seen found under a public number: the found reply is read as the tracking page
  reads it. The live check covers the route and its not-found answer.

## Numbers

No public page shows a Hechen Freight number, so there is no rule and detection never offers the carrier: parcels
reach it by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and
hyphens.

## Testing

Set `ZJHCEXP_TRACKING_NUMBER` (and `ZJHCEXP_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/zjhcexp`.
