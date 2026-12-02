# Luyao International

Luyao International parcels use enabled universal providers. There is no dedicated adapter.

Luyao International (路遥国际货运, 杭州路遥国际货运代理有限公司) is a Hangzhou forwarder of express, dedicated-line and air and sea freight. Its site is hzlyex.com.

## Why there is no adapter

Its tracking page on a bare IP address reads `api/traces/<number>` there, over plain HTTP, with an empty bearer token and no CAPTCHA, and answers an unknown number with code 101, "对象不存在". No public page shows a Luyao number, so a found reply has not been seen.

## Links

Its tracking page takes the number from a form, not its address, so no link names it.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
