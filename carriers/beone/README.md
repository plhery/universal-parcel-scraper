# Beone

Beone parcels use enabled universal providers. There is no dedicated adapter.

Beone Logistics is a Dubai forwarder carrying air, sea, courier and e-commerce freight from China to the Gulf. Its
site is ibeone.com.

## Why there is no adapter

Its tracker renders on the server from its address, up to ten Beone references or Chinese domestic courier numbers
in `tracking_references`, without a session or CAPTCHA, and says "Sorry no shipments found with these tracking
references!" for an unknown one. No public page shows a Beone number, so a found reply has not been seen.

## Links

The English and Chinese tracking pages open numbers from their `tracking_references` parameter.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
