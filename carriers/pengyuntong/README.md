# Pengyuntong Freight

Pengyuntong Freight (鹏运通物流, 深圳市鹏运通货运有限公司, pyt88888.com) is a road freight firm from Shenzhen
with branches across China. Its site's query box opens the guest waybill query of a 3PL platform at
3pl.56news.cn under the firm's client id, as the site's
[`Scripts/index.js`](http://www.pyt88888.com/Scripts/index.js) sets them.

## How it works

1. `direct`: `GET http://3pl.56news.cn/search_result.aspx?id=342&values=<number>`, the search page. For a waybill
   the firm holds, it frames the waybill's detail page by the waybill's id on the platform; the reader then opens
   `GET http://3pl.56news.cn/kf-Equery/Trackdetail.aspx?pguid=<id>&id=342`, which renders the number and the rows.
   No session, cookie, account or browser.
2. `retry`: the same two requests once more when they fail to reach the platform or hang.

- The search page's message 该运单号无数据！ is not found; another message is indeterminate. The frame must be the
  detail page under the firm's client id: other firms share the platform.
- The detail page's number must be the number asked. A page without it or the rows is a changed page, or a
  challenge when it is a bot check.

## Notes

- Rows are oldest first on the page, each a date, a time, the waybill's state and a remark. They keep their wall
  clock as `local_time` and are dated on China's clock with `carrier` as the basis.
- A row that starts with a city and a branch (深圳（西丽）已开单入库) gives them as its location, read by the
  Lanqiao-style wording reader in [`../xsb56/parser.ts`](../xsb56/parser.ts), which also drops contacts inside a
  row.
- Under the rows, 目的地址 is the recipient's address, often a town alone, and 签收人信息 whoever signed for a
  delivered waybill.
- The platform and the firm's site are plain HTTP only.

## Limitations

- The page gives the consignment's weight without a unit, so it is not read. Its pieces and goods, the destination
  branch's contacts and the progress picture are left out too.
- No delivery estimate: the rows' expected-arrival column is hidden and empty.

## Numbers

The public sample is seven bare digits, a shape many carriers share, so the adapter answers explicit selection
and declares no recognition. The sample and its source are in [`numbers.json`](numbers.json).

## Links

The search link is the firm's home page, whose query box opens the platform's waybill query, and the help link its
contact page, both on www.pyt88888.com over plain HTTP as the site serves no HTTPS.

## Testing

`npm run test:carriers:live -- carriers/pengyuntong` tracks the public sample, or the number in
`PENGYUNTONG_TRACKING_NUMBER`, and checks an invented number, or the one in `PENGYUNTONG_UNKNOWN_NUMBER`, reads as
not found.
