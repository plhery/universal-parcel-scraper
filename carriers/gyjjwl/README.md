# Guiyang Jiaji Transport

Guiyang Jiaji Transport (贵阳佳吉运输有限公司, gyjjwl.com) is a road freight firm from Guiyang, apart from the
national Jiaji network. It tracks its waybills on the shared online tracking page of Keppon's TMS
(科邦在线查询平台), under the tenant id its site's 货单查询 link gives
([archived site](https://web.archive.org/web/20240619093947/http://www.gyjjwl.com/)).

## How it works

1. `direct`: one `GET http://se.keppon.cn:8057/OnlineTrack.aspx?cid=7103&yid=<number>` through the Keppon reader
   in [`../huaxintai/keppon.ts`](../huaxintai/keppon.ts). The server renders the waybill's summary and rows into
   the page.
2. `retry`: one more try when the request fails to reach the page or hangs.

- The summary row and the bold number over the rows must both be the number asked. The summary's line
  没有搜到任何运单信息 is not found; a page without the summary is a changed page, or a challenge when it is a bot
  check.
- The page finds a waybill only under its firm's tenant id: other firms share the host.

## Notes

- The site's link opens Keppon's WeChat page for the tenant; the platform's tracking page answers the same tenant
  id with the waybill's rows. It is plain HTTP only, so the catalog gives it no canary.
- The firm's own site no longer resolves; its waybills still answer on the platform.
- Rows are oldest first on the page and dated on China's clock with `carrier` as the basis, each keeping its wall
  clock. A row that starts with a city or branch in brackets has it as its location.
- The last row of a delivered waybill names the signer, who stands in the result's own field; drivers, plates and
  phones are dropped. The newest day a row plans the delivery for is the expected day until then.

## Limitations

- The progress bar under the rows and the summary's branches and state are not read; the rows carry the history.
- No destination or weight.

## Numbers

The public samples are nine and twelve bare digits, a shape many carriers share, so the adapter answers explicit
selection and declares no recognition. The samples and their sources are in [`numbers.json`](numbers.json).

## Links

The search link is the firm's page on Keppon's tracking platform, under its tenant id, over plain HTTP as the
platform serves no HTTPS.

## Testing

`npm run test:carriers:live -- carriers/gyjjwl` tracks the public sample, or the number in
`GYJJWL_TRACKING_NUMBER`, and checks an invented number, or the one in `GYJJWL_UNKNOWN_NUMBER`, reads as not found.
