# Asiafly

Asiafly (亚翔, Shenzhen Yaxiang International Freight Forwarding) runs air and sea lines from China to
Australia, handing parcels to Australian carriers, and a postal parcel line to Brazil. Its site is
asiaflyexp.com.

## How it works

1. `direct`: one `POST https://www.asiaflyexp.com/openapi.php?act=getOrderInfoBySn` with the form field
   `nos`, as the order search does. It needs no session, token, CAPTCHA or browser.
2. `retry`: the request once more when it fails to reach the site or hangs. The first try gets half of
   the budget.

- The reply is a list of orders in the format [Suhu](../suhu/README.md)'s site answers with too, read by the
  same code. The order must name the number asked. An empty list is not found.
- An order without a scan is no history: Asiafly holds it.
- Recognition makes the same request.

## Notes

- Scan times are wall clocks without a zone and stay `local_time`. In China they are Beijing's.
- `RTV`, "Shipment arrived at facility.", is the first scan and means that Asiafly has the parcel. The site
  publishes no list of its codes: one the map does not know falls to the shared wording rules.

## Limitations

- The reply names no Australian or Brazilian carrier and no number of theirs.
- The page shows photos of the parcel to signed-in customers only.

## Numbers

No public page shows an Asiafly number. The one shape its search is known to hold is C1 and twelve digits,
which `asiafly-1` suggests at low confidence, since the site names no layout of its own. The adapter also
sends other numbers of letters and digits when a reader names Asiafly.

## Links

The tracking page opens the number from its `no` parameter.

## Testing

`npm run test:carriers:live -- carriers/asiafly`, with `ASIAFLY_TRACKING_NUMBER` and optionally
`ASIAFLY_UNKNOWN_NUMBER` set outside the repository.
