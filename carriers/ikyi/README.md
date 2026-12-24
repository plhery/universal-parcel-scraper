# Kuaiyi Logistics

Kuaiyi Logistics (快翼物流) is a road freight firm in Qingpu, Shanghai, running LTL and full-truck lines across China.
Kuaidi100 lists it as 精翼运通 with i-kyi.com as its site; that site names the firm 快翼物流 and its tracking page
answers Kuaidi100's test number.

## How it works

1. `direct`: one `GET http://www.i-kyi.com/openapi/findtrace?orderNo={number}`, the request the site's tracking page
   (`wlcx.html`) sends. It carries the page's `ApiKey` and `Version: 1` headers, the same for every visitor; no
   session, cookie, account or browser. The site serves plain HTTP only.
2. `retry`: the same request once more when the first fails to reach the service or hangs. The first gets half of
   the budget, so the retry fits in the rest.

The reply is JSON, `{IsSuccess, Message, StatusCode, Data: {Tracks: [{OperationOn, Remark}]}}`, newest first.
`IsSuccess` with no row is the answer for a number the firm holds no waybill under: the page shows 查无记录 for it.
A refusal (`IsSuccess` false) is inconclusive, HTML is a browser check or a changed reply, and a non-200 reply is a
moved route.

## Notes

- The reply does not repeat the number; the service is asked for the whole number.
- Rows give a wall clock to the minute and no zone; each keeps it as `local_time` and is dated on China's clock with
  `carrier` as the basis.
- The loading row is written 配载运单,车辆…,司机:…, with the truck's plate and the driver's name after the labels.
  The wording stops before them, and that driver, of the line haul, is not the recipient's courier. A signer a row
  names is taken out of the wording too and is the result's signer.
- Branch staff can withdraw a row: a delivery can be followed by 撤回到已到达 and a later delivery. The rows keep that
  order, so the stage follows the newest.
- An expected delivery day (预计8/26送) gets no stage.

## Limitations

The tracking server refuses connections, so no parcel can be read.

No location, weight, piece count or proof of delivery: the rows hold a clock and a wording alone. The tracking
page takes no number in its address, so there is no tracking link.

## Numbers

The example is S and ten digits, the first six its date. That shape is not documented and says nothing about the
firm, so there is no detection rule and no recognition: a lookup asks Kuaiyi only when the user picks it.

## Testing

`npm run test:carriers:live -- carriers/ikyi` reads the public sample, or `IKYI_TRACKING_NUMBER`.
