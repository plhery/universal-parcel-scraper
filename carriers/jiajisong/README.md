# Jiajisong Transport

Jiajisong Transport (贵州加急送运输有限公司, gzjjswl.com) is a road freight firm from Guiyang. It tracks its
waybills on the shared online tracking page of Keppon's TMS (科邦在线查询平台), under the tenant id its site's
运单查询 link gives ([archived site](https://web.archive.org/web/20250825104515/http://www.gzjjswl.com/)).

## How it works

1. `direct`: one `GET http://se.keppon.cn:8056/OnlineTrack.aspx?cid=6022&yid=<number>` through the Keppon reader
   in [`../huaxintai/keppon.ts`](../huaxintai/keppon.ts). The server renders the waybill's summary and rows into
   the page.
2. `retry`: one more try when the request fails to reach the page or hangs.

- The summary row and the bold number over the rows must both be the number asked. The summary's line
  没有搜到任何运单信息 is not found; a page without the summary is a changed page, or a challenge when it is a bot
  check.
- The page finds a waybill only under its firm's tenant id: other firms share the host.

## Notes

- The site links the page by an IP address that no longer answers; the platform's host serves the same page on
  the same port. It is plain HTTP only, so the catalog gives it no canary.
- Rows are oldest first on the page and dated on China's clock with `carrier` as the basis, each keeping its wall
  clock. A row that starts with a city in brackets has it as its location.
- The last row names the signer, who stands in the result's own field; drivers, plates and phones are dropped.

## Limitations

- The progress bar under the rows and the summary's branches and state are not read; the rows carry the history.
- No destination or weight.

## Numbers

The one public sample is JJS and seven digits, too little for a detection rule, so the adapter answers explicit
selection and declares no recognition. The sample and its source are in [`numbers.json`](numbers.json).

## Links

The search link is the firm's page on Keppon's tracking platform, under its tenant id, over plain HTTP as the
platform serves no HTTPS.

## Testing

`npm run test:carriers:live -- carriers/jiajisong` tracks the public sample, or the number in
`JIAJISONG_TRACKING_NUMBER`, and checks an invented number, or the one in `JIAJISONG_UNKNOWN_NUMBER`, reads as not
found.
