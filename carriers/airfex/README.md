# Airfex

Airfex parcels use enabled universal providers. There is no dedicated adapter.

Airfex (亚风快运) is a Chinese road and express carrier for domestic and international freight. Its site is airfex.net.

## Why there is no adapter

Its tracking page asks `searchOrder.aspx` for the number in `o`, over plain HTTP, without a session or CAPTCHA, and says "没有找到你要查找的信息" for an unknown one. No public page shows an Airfex number, so a found reply has not been seen.

## Links

Its tracking page takes the number from a form, not its address, so no link names it.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
