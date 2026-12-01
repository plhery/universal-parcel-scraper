# VIPex

VIPex parcels use enabled universal providers. There is no dedicated adapter.

VIPex Company Limited sends parcels between its offices at VIP bus stations in Accra, Kumasi,
Sunyani, Tamale and Techiman, across Ghana. It is on the Postal and Courier Services Regulatory
Commission's list of licensed courier operators. `vipex.com.gh` redirects to `vipexparcels.com`.

## Numbers

The tracking code is printed on the sending receipt, with a QR link to its page. No public page
shows a whole code or its layout, so there is no rule.

## Why there is no adapter

The tracker opens `/track/<code>`, whose script asks
`app.vipexparcels.com/v1/public/tracking/<code>`. With no public code to check its replies
against, there is no adapter.

## Links

`vipexparcels.com/track/<code>` (or `/tracking/`, `/tracker/`, and the same paths on
`vipexparcel.com`) opens one parcel. The www hosts fail their certificate check.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
