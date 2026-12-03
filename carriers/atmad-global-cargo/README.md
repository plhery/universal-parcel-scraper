# ATMAD Global Cargo

ATMAD Global Cargo (深圳市隆诚国际货运代理有限公司, 隆诚国际) is a Shenzhen forwarder with air, sea and parcel lines to
the Gulf states, South Africa and the United States, and offices in Guangzhou, Dubai and Oman. Its site,
atmadcargo.com, sends its tracking box to dtdtracking.com.

## How it works

1. `direct`: one `POST http://www.dtdtracking.com/api.php` with `soNum={number}`, as the tracker's page sends it,
   with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- The tracker answers `0` for a number it does not hold: only that is not found. Otherwise it answers the parcel's
  rows, a wording and a time each, which the page lists as given and the adapter orders newest first.
- Rows give no zone, and the firm works in China and the Gulf: each keeps its wall clock in `local_time`. No wording
  of the firm's own has been seen, so rows are staged by the shared wording rules.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script draws. The live check covers
  the route and its not-found answer.
- The reply does not repeat the number, so the rows are taken as the parcel's. No place, delivery estimate, weight or
  delivery carrier.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier: parcels reach it
by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

The tracker looks numbers up in place, so no address names one and the catalog gives no tracking link. The tracker and
the firm's site are served over plain HTTP only.

## Testing

Set `ATMAD_GLOBAL_CARGO_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/atmad-global-cargo`. The not-found check asks an invented number, or
`ATMAD_GLOBAL_CARGO_UNKNOWN_NUMBER` when set.
