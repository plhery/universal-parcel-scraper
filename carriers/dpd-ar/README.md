# DPD Argentina

DPD Argentina is the group's parcel network in Argentina, run with TASA Logística
([company page](https://dpd.com/ar/en/company)). The tracking box on
[dpd.com/ar](https://www.dpd.com/ar/es/) hands the number to myDPD, DPD's consumer site, which
also serves [DPD Switzerland](../dpd/README.md), [DPD Netherlands](../dpd-nl/README.md) and
[DPD Hungary](../dpd-hu/README.md). Tracked through the myDPD guest service with Argentina's
business unit.

## How it works

1. `direct`: the guest API of the myDPD Android app, with `businessUnit=DPD-AR` and no
   postcode. The Firebase installation, Remote Config and OAuth token come first, as for
   [DPD Switzerland](../dpd/README.md#how-it-works), and are cached per instance.

- The reply must name the requested parcel and list dated milestones. A details 404, or a 400
  typed `PARCEL_NOT_FOUND`, is not found; another 400 or a reply without milestones is
  inconclusive, and malformed milestones are a schema error.
- Cloudflare's challenge page, whatever its HTTP status, is a challenge, and HTTP 429 a rate
  limit. No tier follows: the Swiss consignee page is not read.

## Notes

- The guest service reads `DPD-AR` apart from the European units. A parcel it finds under
  `DPD-NL`, `DPD-HU` or an unknown unit code, it does not find under `DPD-AR`. A parcel found
  under the Argentine unit is therefore Argentina's, and is filed under DPD Argentina wherever
  DPD places it. The adapter names no delivery carrier.
- Without a postcode DPD gives each milestone once, with its newest date and DPD's offset but
  no place, so the answer is marked `history_truncated` for enabled providers to complete.
- The catalog asks for no postcode: the guest lookup answers without one.
- A clock DPD names no zone for is read in Argentine time.
- [DPD's map](../dpd/status.ts) stages the codes, and the codes it leaves unmapped stay so
  ([status.ts](status.ts)).

## Limitations

- No public DPD Argentina parcel has been tracked yet ([`numbers.json`](numbers.json)). The
  adapter takes DPD's fourteen-digit parcel number, with or without its check character, as
  every other myDPD unit does. A number of another shape is refused before any request.
- Detection does not offer DPD Argentina: the fourteen-digit shape is every DPD network's, and
  no Argentine parcel shows which range it uses. The carrier is chosen by hand.
- The reply has no places, sender, weight or pickup point, and gives the delivery day without
  a window.

## Links

DPD Argentina's tracking box opens one parcel at `www.dpdgroup.com/ar/mydpd/my-parcels/track`
with the number in `?parcelNumber=`, and results link there. Such links, and others on the
group site under `/ar/`, name DPD Argentina.

## Testing

```sh
DPD_AR_TRACKING_NUMBER=... npm run test:carriers:live -- carriers/dpd-ar
```

Without a number the live test asks only an invented one, which must come back not found.
Fixtures are synthetic ([fixtures/README.md](fixtures/README.md)).
