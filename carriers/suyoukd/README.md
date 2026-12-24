# Suyou International Express

Suyou International Express (速优国际快递, suyoukd.com) is a forwarder taking parcels in at a warehouse in
Cherry Hill, New Jersey, which its rows call its New York warehouse, and sending them to China, where a courier
such as Yunda delivers. Tracked through the kdfei.cn forwarding platform its search page asks.

## How it works

1. `direct`: one `POST https://api.kdfei.cn/api/getwlbill_web` with the form `param=ak&searchkey={number}`
   through the kdfei reader in [`../ztcce/kdfei.ts`](../ztcce/kdfei.ts). `ak` is Suyou's tenant code on the
   platform; the page sends the same query as a GET. It needs no cookie, token or account.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the
   budget.

- HTTP 200 with an empty body is the service's only answer for a number the tenant does not know. Only that is
  not found. A reply whose `state` is not 1 is inconclusive, a waybill whose `pkval` is not the number asked is
  refused, HTML is a browser check or a changed route, and any other status is a moved route or a request the
  service refuses.
- The tenant code scopes the waybills: another tenant's code finds none of Suyou's.

## Notes

- `createtime` is a wall clock with no zone. The Cherry Hill warehouse's rows are on Eastern time with `place` as
  the basis; rows from the arrival in China on would be on China's clock.
- When the courier in China does not answer the platform, the platform adds a row dated when it asked, such as
  韵达物流信息暂时无法查询. It is no scan of the parcel, and the reader leaves it out.
- `expresscom` and `expressid` name the courier in China and its number. They become the delivery carrier and the
  delivery tracking number when that courier's rules offer the number.
- `phone` is never read; it was empty on every reply seen. `endcity` is the recipient's city, the only
  part of the address the service gives.

## Limitations

- The page also asks for the number with `-1`, `-2` and so on after it, the pieces of a waybill split into
  parcels; the adapter reads the waybill itself.
- No public sample shows a row past the warehouse, or the courier's own rows.
- No delivery estimate, weight, service name, location, sender or recipient's name.

## Numbers

Kuaidi100's test number is SY and eight digits; the home page shows SYS and nine digits in its tracking box,
ZTCCE's shape on the same platform and one Purolator's and TNT Australia's rules take. Detection names Suyou for
neither, and the adapter answers explicit selection for any number of 6 to 30 letters and digits. The samples and
their sources are in [`numbers.json`](numbers.json).

## Links

`suyoukd.com/index.php?m=content&c=index&a=lists&catid=19?key={number}` is the site's search page; its script
reads the number after the address's second question mark and asks the service as the page opens. The search page
is the home page, with its tracking box.

## Testing

`npm run test:carriers:live -- carriers/suyoukd` tracks the public sample, or the number in
`SUYOUKD_TRACKING_NUMBER`, and checks an invented number, or the one in `SUYOUKD_UNKNOWN_NUMBER`, reads as not
found.
