# SXJD Freight

SXJD Freight parcels use enabled universal providers. There is no dedicated adapter.

SXJD Freight (顺心捷达), part of the SF group, carries less-than-truckload freight and large parcels across
China through a franchise network. Its site is sxjdfreight.com.

## Numbers

No public page shows one of its numbers, so there is no rule.

## Why there is no adapter

Its waybill query takes up to ten numbers separated by commas or spaces and looks them up without a login,
but only past a GeeTest v4 icon puzzle, which a guest gets on every lookup:

1. `POST https://www.sxjdfreight.com/gateway/sx-cms-openapi/public/waybill/verifySearchWaybill` with
   `{"ewbNo"}` answers a `verifyId` and `result: false` for a guest.
2. `POST .../public/waybill/queryCargos` with `{"ewbNo", "verify_id"}` and the solved puzzle's
   `lot_number`, `captcha_output`, `pass_token` and `gen_time` gives the waybill and its scans.
   Without them it answers code 500, "验证码校验失败". The list query `.../noLogin/queryCargoList3`
   answers the same.

The puzzle asks for three icons to be clicked in order on a dithered picture. GeeTest serves only
that puzzle for the site's captcha id, whatever puzzle type the client asks for, so the slider
TRAWL solves for SF Express does not apply. The sender's or recipient's phone (last four digits)
opens more details after that. No guest app route is known.

No public number is known to see a found reply.

## Links

Its waybill query looks numbers up in place, so no address names one.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
