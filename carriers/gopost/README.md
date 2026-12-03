# GoPost

GoPost shipments use enabled universal providers. There is no dedicated adapter.

GoPost is the international express service of Tín Phát Express in Ho Chi Minh City, which consolidates
shipments abroad. It is on Ho Chi Minh City's register of postal enterprises.

## Numbers

No public page shows one of its codes, so there is no rule.

## Why there is no adapter

The tracker reads `https://api.tinphatexpress.vn/api/v2/tracking/<code>`, and other paths for its partners'
legs. The v2 lookup answers any number, another carrier's too, with a tracking aggregator's history
of it, so a reply does not show that GoPost holds the number. GoPost's own scans (`kgTracking`) are
the only sign of that, and the page moves their clocks back seven hours or not depending on the
scan's status. With no public code to check those scans and their clocks against, there is no
adapter.

## Links

`trackinggopost.com/?tpCode=<code>` opens one shipment.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
