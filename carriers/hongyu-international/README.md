# Hongyu International

Hongyu International parcels use enabled universal providers. There is no dedicated adapter.

Hongyu International (鸿誉国际, 广州鸿誉国际物流有限公司) is a Guangzhou forwarder with lines to Russia, Kazakhstan, Belarus and Kyrgyzstan. Its site is hypro920.com.

## Why there is no adapter

Its tracking page posts `{"order": <number>}` to `order/details` on a bare IP address, over plain HTTP, without a session or CAPTCHA, and says "暂未查询到物流信息" for an unknown one. No public page shows a Hongyu number, so a found reply has not been seen.

## Links

Its tracking page takes the number from a form, not its address, so no link names it.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
