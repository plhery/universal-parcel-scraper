# LocQar

LocQar parcels use enabled universal providers. There is no dedicated adapter.

LocQar Technologies runs solar-powered parcel lockers in Accra and Tema, Ghana, for sending,
drop-off and pickup. It is on the Postal and Courier Services Regulatory Commission's list of
licensed courier operators.

## Numbers

Its waybills come by SMS. No public page shows a whole waybill, and the form's placeholder is not
a sample, so there is no rule.

## Why there is no adapter

The tracking page asks `api.locqar.com/api/public/track/<waybill>`, with no key. The lookup by
phone number sends a code by SMS first. With no public waybill to check its replies against, there
is no adapter.

## Links

`locqar.com/track?waybill=<waybill>` opens one parcel; the page looks the waybill up in capitals.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
