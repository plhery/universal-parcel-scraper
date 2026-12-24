# Pro Carrier

Pro Carrier, formerly DG, is a UK freight and cross-border e-commerce delivery business. Its
tracker shows each parcel under Pro Carrier's number together with the partner carrier that
moves or delivers it, such as Royal Mail, InPost or Colis Privé, and links to that partner's
tracker. Tracked through the tracker's own page.

## How it works

1. `direct`: one `GET https://tracking.weareprocarrier.com/?tn={number}`. It needs no cookie,
   token or key. The server renders the parcel's details and its history, which it has listed
   newest first and oldest first: the first and last clocks tell which.
2. `retry`: one more attempt after a failure to reach the tracker, inside the budget.

- An unknown number is HTTP 200 with the search form and the notice
  `Shipment not found ({number})`, which must repeat the number asked. A 404 or a redirect is
  a moved route.
- Cloudflare answers plain HTTP with its managed challenge, HTTP 403 and
  `Just a moment...`, which the adapter reports as a challenge; datacenter and home networks
  alike get it. Every page carries Cloudflare's script beacon, which is not a check.
- The parcel's details must echo the number asked.
- Recognition makes the same request.

After an identified browser challenge, `trawl` opens the same tracking address in the
configured browser service. The carrier parser checks the whole shipment identity.
Definite answers, rate limits and malformed replies do not launch a browser.
After the challenge, lookups with a browser service skip `direct` and `retry` for a few hours
([DirectRest](../../core/runner/directRest.ts)), so each one costs a browser read only; the
first one after that asks plain HTTP again. Recognition stays HTTP-only.

## Notes

- Scan clocks are wall clocks to the second with no zone, from the UK and from the destination
  country, so they stay `local_time` and the page's order stands.
- Event names are the tracker's own lower-case vocabulary for Pro Carrier's scans and the
  partners' scans it relays, mapped in [`statuses.json`](statuses.json). On a return from the
  US, USPS's delivery to Pro Carrier's returns address arrives as "arrived at processing
  centre", which stays in transit. Email notices to the recipient have no stage.
- Who took the parcel is `signed_by`, from the comment of the delivery. The other comments are not
  read: they repeat the event name or carry the partner's free text.
- The partner button's host and path name the delivering carrier; its query is never read,
  because Colis Privé's carries the recipient's postcode. InPost's UK tracker is mapped here.
  The Carrier Tracking Number becomes `delivery_tracking_number`. Colis Privé's tracker needs
  the postcode as well, so its parcels get no automatic hand-off, and a longer Colis Privé
  value is not kept.
- The service code and weight are kept. The destination's town is `receiver_address`.

## Limitations

- No per-scan place, no delivery time as an instant and no estimate.
- The tracker also answers the labels of the partners a parcel travels with; the adapter takes
  Pro Carrier's own numbers only.

## Numbers

Lookups archived from its tracker show `DG` and eleven digits from the DG years, which
`pro-carrier-1` suggests. Two characters and eleven digits is also La Poste's family, and its
low-confidence rule takes them too, so neither rule names a carrier alone. A recent parcel uses
`UBG` and nine digits, and a parcel from the US that Pro Carrier hands to SpeedX uses `PLT` and
nine digits. Both are the layout of Purolator's and TNT Australia's rules; one sample does not
establish either family, so no rule claims them, though the adapter accepts both. A universal
provider that names Pro Carrier for such a number leads the app to this adapter. The tracker also answers for the
labels of the carriers a parcel travels with: Royal Mail labels for domestic parcels, `JJD`
labels, USPS labels on returns from the US and Fast Despatch Logistics numbers. Those stay with
their own carriers' rules. The samples and their sources are in [`numbers.json`](numbers.json).

## Links

The tracker at `tracking.weareprocarrier.com` reads the number from `tn`, so
`tracking.weareprocarrier.com/?tn={number}` opens one parcel. An integration guide prints the
address with a doubled slash before the query, which opens the same page. A link names Pro
Carrier for whatever number it carries, so a partner's label in it fails the adapter's number
check and falls to enabled universal providers.

## Testing

`npm run test:carriers:live -- carriers/pro-carrier`, with `PRO_CARRIER_TRACKING_NUMBER` and
optionally `PRO_CARRIER_UNKNOWN_NUMBER` set outside the repository.
