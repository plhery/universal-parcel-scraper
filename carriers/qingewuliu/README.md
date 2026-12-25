# Qinge Logistics

Qinge Logistics (秦歌物流, 甘孜州秦歌物流有限公司) is a road freight firm in Garzê, Sichuan, carrying
between Chengdu's branches and the prefecture's towns. Its site's 物流查询 page looks waybills up
by number.

## How it works

1. `direct`: `GET http://www.qingewuliu.cn/wl_ydcx.aspx` for the page's ASP.NET form, then a `POST`
   of the form back with its view state, the number in `danhao` and the 立即查询 button. The page
   asks no cookie, session or account. The host answers plain HTTP only.
2. `retry`: one more try when a request fails to reach the site or hangs.

- The answer keeps the number in its box, which must be the number asked.
- A grid headed 时间 and 地点和跟踪进度 lists the history, newest first. In its place, the picture
  `images/myxx.png` (没有任何信息…) is the page's answer for a number it holds nothing under, the
  only not-found answer. A page with neither is a changed page, and a bot check a challenge.

## Notes

- Rows are dated on China's clock with `carrier` as the basis, each keeping its wall clock.
- A row's location is the station in brackets that starts it, as in 【海霸王】网点已接件 and
  已到【龙泉驿】分拨中心. 已运往【…】的途中 brackets the town the freight goes to, so it gives none.
- The signature row names the signer after 签收人, who becomes `signed_by` on a delivery, and ends
  with a courtesy line. The row's wording is kept without either.
- The firm's wordings are in [`statuses.json`](statuses.json).

## Limitations

- The site now shows IIS's default page and the query page answers 404, so a lookup fails as the tracker being
  unavailable, never as not found, and falls back to universal providers when they are enabled. The adapter stays
  for when the page comes back.
- No origin, destination, weight or expected delivery.
- The page has no address that opens a waybill, so the carrier has no tracking link.

## Numbers

The sample is a bare run of eleven digits, a shape many carriers share, so there is no detection
rule: a lookup asks Qinge only when the user picks it. The sample and its source are in
[`numbers.json`](numbers.json).

## Testing

`QINGEWULIU_TRACKING_NUMBER=… QINGEWULIU_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/qingewuliu`
