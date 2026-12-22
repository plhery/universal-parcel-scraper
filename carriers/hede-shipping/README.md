# Hede Shipping

Select Hede Shipping and enter an equipment number in its [cargo tracker](http://elines.hedehk.com/cargoDynamicEN). This adapter reads the native HTTP equipment form. The [Hede community portal](https://hede.orcapayments.app/container-tracking/) provides an HTTPS tracking form for manual lookup, and is the link readers get: the cargo tracker has no HTTPS.

The native lookup echoes the complete container number and includes dated movements under that equipment. The adapter uses those rows across voyages. It keeps their port clocks as printed. Vessel and terminal movement dates in the bill summary can be estimates, and an equipment gate-out does not establish the consignee's delivery. The container's return by the consignee does: the cargo is out of it.

```sh
HEDE_SHIPPING_TRACKING_NUMBER=… HEDE_SHIPPING_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/hede-shipping
```
