# Fuliyuan Logistics

Fuliyuan Logistics (贵州富利源物流有限公司, gzfly56.com) is a road freight firm from Guiyang running lines between
Guizhou and other provinces. It tracks its waybills on the shared online tracking page of Keppon's TMS
(科邦在线查询平台), under the tenant id its site's 货单查询 link gives
([archived site](https://web.archive.org/web/20251031175729/http://www.gzfly56.com/)).

## How it works

1. `direct`: one `GET http://se.keppon.cn:8057/OnlineTrack.aspx?cid=6212&yid=<number>` through the Keppon reader
   in [`../huaxintai/keppon.ts`](../huaxintai/keppon.ts). The server renders the waybill's summary and rows into
   the page.
2. `retry`: one more try when the request fails to reach the page or hangs.

- The summary row and the bold number over the rows must both be the number asked. The summary's line
  没有搜到任何运单信息 is not found; a page without the summary is a changed page, or a challenge when it is a bot
  check.
- The page finds a waybill only under its firm's tenant id: other firms share the host.

## Notes

- The page is plain HTTP only, so the catalog gives no tracking link or canary.
- Rows are oldest first on the page and dated on China's clock with `carrier` as the basis, each keeping its wall
  clock. A row that starts with a city or branch in brackets has it as its location.
- The loading row gives an inquiry phone and the last row names the signer; the reader drops both, as it does
  drivers and plates.

## Limitations

- The progress bar under the rows and the summary's branches and state are not read; the rows carry the history.
- No destination or weight.

## Numbers

The one public sample is FLY and eight digits, too little for a detection rule, so the adapter answers explicit
selection and declares no recognition. The sample and its source are in [`numbers.json`](numbers.json).

## Testing

`npm run test:carriers:live -- carriers/fuliyuan` tracks the public sample, or the number in
`FULIYUAN_TRACKING_NUMBER`, and checks an invented number, or the one in `FULIYUAN_UNKNOWN_NUMBER`, reads as not
found.
