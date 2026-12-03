# Fixtures

Replies of `GET www.yiwenjin.cn/system-service/api/trace/getTraceList`, the lookup YHA's tracking page,
[www.yha56.com/page/indexDetail/indexDetail2.html](https://www.yha56.com/page/indexDetail/indexDetail2.html), asks.

- `waybill.json` is synthetic: no YHA number is public. It follows the layout the tracking page's script reads and
  draws, `data.list[0].result[]` of `scanDatetime`, `scanStation`, `remark` and `scanStatus`, with an invented
  manifest, wordings, places and clocks.
- `not-found.json` is the live reply for an invented number.
