# Sprint

Sprint parcels use enabled universal providers. There is no dedicated adapter.

Sprint is an Egyptian last-mile courier for online shops. Its website, sprint.xyz, serves its hosting provider's
certificate and its page for a domain the provider no longer maps, so the catalog sends people to the public order
tracking page of its merchant portal.

## Numbers

No public page shows a Sprint number, so there is no rule.

## Why there is no adapter

The tracking page is a Flutter app. Its script sends the number to the Firebase callable function `multiWaybillSearch`
of project `sprint-af066`, with the client code of the signed-in merchant's organization, which a guest does not have.
The function answers every number, with the client code null, empty or left out, with the error `Organization not
found.`, so the tracker cannot tell a parcel it holds from one it does not. The script's own answer for an unknown
number, `Waybill Detail Unavailable`, never comes. No public number is known to check it against.

## Leads

A found reply lists waybills under `waybillTrackDetailList`, each with `currentStatus` and its rows under
`waybillTrackingDetail` (`actionLabel`, `customStatus`, `remarks`, `dateTime`, `updatedOU`). This is LogixERP's data
model, the platform [G4S Courier Kenya](../g4s-kenya/README.md) tracks on too.

## Links

The portal's `/orderTracking/<number>` route opens the same empty search form, without the number,
so there are no tracking links.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
