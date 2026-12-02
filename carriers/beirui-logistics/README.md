# Beirui Logistics

Beirui Logistics parcels use enabled universal providers. There is no dedicated adapter.

Beirui Logistics (贝瑞物流, 深圳市贝瑞供应链有限公司) is a Shenzhen forwarder of small parcels to Europe and the United States and of FBA freight. Its site is beiruiexp.com.

## Why there is no adapter

Its tracking page posts the number as `n` to `tools/track.htm`, then reads `trackinfo.htm`, over plain HTTP, without a session or CAPTCHA, and says "无数据" for an unknown one. No public page shows a Beirui number, so a found reply has not been seen.

## Links

Its tracking page takes the number from a form, not its address, so no link names it.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
