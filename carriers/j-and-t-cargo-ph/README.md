# J&T Cargo Philippines

Tracks J&T Cargo's Philippine network, the bulky-parcel carrier Shopee Philippines uses, separate
from [J&T Express Philippines](../j-and-t/README.md). Its site runs the same tracking software as
[J&T Cargo](../j-and-t-cargo/README.md) in Indonesia, on a host of its own, and this adapter
reads it with that carrier's module.

## How it works

1. `direct`: one anonymous `POST` to the network's
   [history endpoint](https://office.jtcargo.com.ph/official/waybill/trackingCustomerByWaybillNo)
   with the waybill, `langType: "EN"` and `searchWaybillOrCustomerOrderId: "1"`, as the
   [tracking page](https://www.jtcargo.ph/networkQuery) sends it. It needs no phone digits,
   token or cookie.

The reply, its identity checks and its unknown-waybill placeholder are the Indonesian
network's: see [J&T Cargo](../j-and-t-cargo/README.md).

## Notes

- The waybills taken are those the tracking page's search box takes: twelve or thirteen digits,
  `R` and eight digits, or `JTC5` and eleven digits. Those checks come from the shared software,
  so they tell nothing about which network issued a number, and detection has no rule until a
  public Philippine waybill shows the network's own shape. A user picks the carrier, or pastes
  a `jtcargo.ph` tracking link.
- The scan codes are the ones the Indonesian network's feed gives; `statuses.json` says so
  entry by entry.
- Scan clocks stay in `local_time`, as the feed states no zone; consumers date them on
  Manila's clock.

## Limitations

- No Philippine history has been read yet: the fixtures follow the Indonesian network's fields.
  The unknown-waybill placeholder is the Philippine endpoint's own.
- Piece waybills and their master are not linked.

## Testing

`npm run test:carriers:live -- carriers/j-and-t-cargo-ph` uses private
`J_AND_T_CARGO_PH_TRACKING_NUMBER` and `J_AND_T_CARGO_PH_UNKNOWN_NUMBER` inputs when supplied.
