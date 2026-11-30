# WSE Logistics

WSE Logistics parcels use enabled universal providers. There is no dedicated adapter.

WSE Logistics (威速易, 广东威速易供应链管理有限公司) is a Guangdong forwarder running lines to the United States and Europe,
Amazon FBA first legs and a warehouse in the United States.

## Numbers

No public page shows a WSE number, so there is no rule.

## Why there is no adapter

Its own tracker, `track.aspx` on gdwse.com, draws the reply server-side without a session or CAPTCHA.
An unknown number gets the notice `未查询到该运单号的信息`. No public number is known to see a found
reply.

## Links

The tracking page opens numbers from its `documentCode` parameter.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
