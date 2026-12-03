# GoLucky Express

GoLucky Express parcels use enabled universal providers. There is no dedicated adapter.

GoLucky (喜运达, 深圳喜运达供应链科技有限公司) is a cross-border operator based in Hangzhou with a
Shenzhen branch. It runs air, sea and land lines and overseas warehouses for Southeast Asia and
Latin America.

## Numbers

No public page shows a GoLucky number, so there is no rule.

## Why there is no adapter

The tracker posts numbers to `erp.goluckyvip.com/ems/api/shipment/routes` as `shipmentNos` with an
Alibaba Cloud CAPTCHA token as `captchaVerifyParam`. A missing token is refused, but an invented token
gets the same empty success as an unknown number, so an empty reply may hide a refused token. No public
number is known to tell the two apart. A found reply lists each number's `trackingNumber`, `shipmentNo` and
`trackings`, each with a `code`, an optional `statusText`, a `time` and a `message`.

## Links

The tracker takes numbers only in its form, so the catalog sends people to the tracking page.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
