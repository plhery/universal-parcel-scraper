# e-Cargo

Tracks e-Cargo shipments by reference through the service behind e-Cargo's tracker.

e-Cargo, of the Cargo Amerford group, imports e-commerce parcels into Israel and delivers them.

## Retrieval

e-Cargo's tracker is a tenant of Logitude's Cargo Tracking, the same as Orian's e-commerce
tracker, and the adapter is Orian's reader ([logitude.ts](../orian/logitude.ts)) with e-Cargo's
host and tenant. One lookup makes the two GETs the tracker page's script makes on
`tracking.e-cargo.co.il/api/CargoTrackingSearch`, with no session, cookie or account:

1. `GetShipments?&Tenant=73&SearchKey={key}&CaptchaCode=&CaptchaKey=` searches the reference in
   lower case, as the page sends it, under the tenant the site's branding bootstrap resolves.
   Only a shipment whose `House` or `CustomerReference` is the whole reference is followed.
2. `GetShipment/?SecurityKey={key}&tenant=73` opens that shipment by the key the search gave.

An empty search without a CAPTCHA is not found. The page asks for an image CAPTCHA at the twentieth
search within 100 seconds; a search that asks for it is a challenge, which the adapter does
not solve. A request that fails to reach the tracker is tried once more within the budget.
Recognition makes the same lookup. The tracker finds only shipments created in the last six
months.

## Scans and clocks

Done milestones with a date and the events become the scans, newest first, on e-Cargo's wall
clocks in Israel. The milestone names the shared rules do not read are in the tenant's map
([status.ts](status.ts)); the rules stage the other milestones and events they read, and the
rest keep no stage.

## Numbers

Its contact page says numbers usually start with `EC`. A reader's parcel gave the layout EC, two
letters and seven digits, which the low rule `e-cargo-1` names. The four letters and seven digits
of a New Zealand sender's consignment number fit it too, so Post Haste and Team Global Express
stay candidates. The adapter takes any reference of six to forty letters and digits, as the
search finds customer references too. The sample is in [`numbers.json`](numbers.json).

## Links

The tracker reads the number from its `searchKey` parameter.

## Testing

Set `E_CARGO_TRACKING_NUMBER` (and `E_CARGO_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/e-cargo`.
