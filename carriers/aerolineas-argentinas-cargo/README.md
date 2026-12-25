# Aerolíneas Argentinas Cargo

Aerolíneas Argentinas Cargo runs domestic and international air freight. Select the carrier and enter the eight-digit serial or the complete air waybill beginning with `044`.

Detection suggests Aerolíneas Argentinas Cargo first, at low confidence, for eleven digits from 044 whose waybill check digit
passes, and recognition asks its tracker: other carriers' eleven digits can look the same.

The airline’s cargo site opens its [SmartKargo tracker](https://aerolineas.smartkargo.com/FrmAWBTracking.aspx) with separate `AWBPrefix` and `AWBNo` parameters. When using the carrier link, enter the serial in the form. The adapter verifies the complete air waybill in the response before reading its summary and both milestone tables.

The tracker gives the booking, acceptance, flight and delivery clocks without offsets. The adapter preserves them as reported with the three-letter airport codes, and gives the gross weight, which the page writes in kilograms. It omits flight and equipment identifiers and delivery order details: whom an order was issued to can be an agent, and is not who signed. A blank result leaves the shipment unconfirmed.

```sh
AEROLINEAS_ARGENTINAS_CARGO_TRACKING_NUMBER=… AEROLINEAS_ARGENTINAS_CARGO_EMPTY_NUMBER=… npm run test:carriers:live -- carriers/aerolineas-argentinas-cargo
```
