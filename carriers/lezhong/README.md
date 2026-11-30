# Lezhong Logistics

Lezhong Logistics parcels use enabled universal providers. There is no dedicated adapter.

Lezhong Logistics (乐众物流, 浙江乐众物流科技有限公司) is a Zhejiang logistics company. Only
`www.lzfba.cn` answers; the bare domain does not.

## Numbers

No public page shows a Lezhong number, so there is no rule.

## Why there is no adapter

The tracking page is the shared Chinese logistics system [XWWT's](../xwwt/README.md) tracker
runs on, on Lezhong's own domain. It asks its order system, `www.lelefba.cn`, with a JSONP lookup
keyed by a hash of the numbers. No public number is known to see a found reply.

## Links

The tracking page reads numbers from its `c` parameter and searches on load.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
