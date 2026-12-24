# Zhengxin Xiaofeixia

Zhengxin Xiaofeixia (正鑫小飞侠, Zhengzhou Xiaofeixia, tcxfx.cn) is a same-city express in Zhengzhou that
also delivers in Luoyang and Shangqiu. It collects merchants' parcels, sorts them at its Zhengzhou
sorting centre and delivers them from numbered stations. Tracked through the waybill search on its site.

## How it works

`direct`, up to four times within the budget:

1. `POST http://www.tcxfx.cn/app/thirdparty/interface.do?cmd=100108` returns the verify code picture, a
   60 by 20 PNG of four digits in base64, and opens the session (`JSESSIONID`) the code is kept in.
2. The shared text model reads the picture locally (`tcxfx` profile in
   `core/transport/text-captcha-worker.mjs`). A reading that is not four digits is not sent.
3. `POST http://www.tcxfx.cn/app/api/interface.do?cmd=100201` with `number` and `validateCode` in that
   session, as the tracking page's script sends them. The reply is JSON, `{code, data, message}`, with the
   rows oldest first in `data`.

- A code answers one search, right or wrong, so every try takes a new picture in a new session.
  无效验证码 is a refused code and takes the next picture; four refused or unread pictures are a challenge.
- Code 300000 with 运单不存在 is the answer for a number the tracker does not know, and so is a success
  without data, which the page shows as 没有查询到运单. Any other refusal is inconclusive.
- The reply does not repeat the number. The search matches the whole number and answers one short of a
  digit as unknown, so a reply stands for the number asked.
- The site answers plain HTTP only: its HTTPS certificate is another host's.

## Notes

- Each row has a step digit and its label (1 下单, 2 取件, 3 中转, 4 派件, 5 签收); the digit is the code and
  gives the stage through `statuses.json`. A digit the map does not list is read from the sentence.
- The sentences name who keyed a row (the merchant or a staff member, with a phone), the courier with a
  phone, and the signer. Those clauses are dropped from the wording. The shop
  that sent the parcel, the courier with their phone and the signer are result fields; the phones of the shop
  and the staff are not read. The station a move left, or the numbered station the
  courier delivers from, is kept as the place.
- The firm works in one zone, so rows are dated on China's clock with `carrier` as the basis; a row the
  clock would date after the read keeps its wall clock alone.

## Limitations

- No delivery estimate, weight, service or recipient.
- Waybills are twelve digits in sequence, so an invented number of that length can be someone's parcel.
  The live test asks an eleven-digit number for the unknown answer.

## Numbers

The public sample is twelve bare digits, a length many carriers share, so detection does not offer the
firm and the adapter answers explicit selection of 8 to 30 letters and digits. The sample and its source
are in [`numbers.json`](numbers.json).

## Links

The search link is the waybill query (运单查询) on www.tcxfx.cn, over plain HTTP as its HTTPS certificate is
another host's.

## Testing

`npm run test:carriers:live -- carriers/tcxfx` tracks Kuaidi100's example number, or the number in
`TCXFX_TRACKING_NUMBER`, and checks that an eleven-digit number, or the one in `TCXFX_UNKNOWN_NUMBER`,
reads as not found.
