# ShipX

ShipX, formerly SG LINK, is the cross-border shipping platform of SGLINK Import Export JSC, a Ho Chi Minh City
company. It consolidates online sellers' parcels from Vietnam, Singapore and Malaysia and sends them to more
than 200 countries through partner carriers such as DHL, FedEx, UPS, bpost, SingPost and USPS. Its site is
shipx.asia; sglink.vn redirects there. InPost's ShipX API is unrelated.

## How it works

1. `direct`: one `GET https://shipx.asia/api/track/{number}`, as the site's shipment tracker sends it, with no
   cookie, token or CAPTCHA. The number goes upper case and without spaces.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- A number ShipX does not hold gets HTTP 404 with the single error "Failed to fetch tracking information.": only that
  is not found. Other errors, and the same error under another status, are inconclusive.
- Rows carry one of ShipX's status codes, which the page names and which set the stage. A row relayed from a partner
  carrier puts the partner's wording and country in its location; the adapter writes that wording as the row's text
  and the country as its place. Other rows take the page's name for their code.
- Rows state no zone, and ShipX's own rows and its partners' are written in different countries: each keeps its wall
  clock in `local_time`. The page sorts them by those clocks, and so does the adapter.
- When live tracking is down, the service answers with the last rows it holds and the page says so; the adapter
  reads those rows like any others.

## Limitations

- The reply does not repeat the number, so its rows are taken as the number's.
- No delivery estimate, weight or partner carrier name. The partner's own number is not given.

## Numbers

A parcel usually travels under its partner carrier's number, which belongs to that carrier; the tracker takes that
number, a ShipX ID or the seller's order reference. ShipX's own IDs are `SX`, nine digits and `VN` in the tracking
page's example, an S10-like layout; the example fails the S10 check digit and the tracker does not find it. No public
page shows a real ShipX ID, so there is no rule and detection never offers the carrier: parcels reach it by an
explicit carrier or a universal provider's carrier name. An ID whose S10 check digit happened to validate would read
as postal mail. The adapter takes 5 to 50 letters, digits and hyphens.

## Links

The tracking page fills its field from its `trackingNumber` parameter, also under its `/vi/`, `/th/`, `/id/`
and `/ms/` language paths, but the visitor still presses Track, so the catalog gives no tracking link.

## Testing

`npm run test:carriers:live -- carriers/shipx-asia` reads the tracking page's example parcel, or
`SHIPX_ASIA_TRACKING_NUMBER` when set outside the repository. The not-found check asks an invented number, or
`SHIPX_ASIA_UNKNOWN_NUMBER` when set.
