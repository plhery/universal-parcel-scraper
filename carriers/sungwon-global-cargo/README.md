# Sungwon Global Cargo

Sungwon Global Cargo parcels use enabled universal providers. There is no dedicated adapter.

Sungwon Global Cargo ((주)성원글로벌카고) is an air and sea forwarder at Incheon Airport's cargo
terminal that also delivers online orders into Korea. Coupang's courier-code table lists it as
SWGEXP. Its site is swgexp.com.

## Numbers

Its shipping numbers are letters and digits, such as the two examples in Coupang's table. Korea Post
or CJ Logistics delivers the last mile under their own waybills, which those carriers' adapters
track. No public page shows a Sungwon shipping number its tracker has answered, so there is no rule.

## Why there is no adapter

The tracking box on its home page only opens Korea Post's 13-digit and CJ Logistics' 12-digit
waybills on a third-party page. Its own tracker, `system.swgexp.com/common/tracking.asp`, and its
newer system on expressweb.co.kr time out. The home page no longer links the tracker.

## Links

Older tracking links open `system.swgexp.com/common/tracking.asp?shipping_no=<number>`; the catalog
reads the number from `shipping_no`.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
