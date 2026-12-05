# DPD Argentina fixtures

Every identifier, reference and timestamp is invented; `05400000000001` is an invented 14-digit
number. No public DPD Argentina reply exists to copy: each file is a guest-API `parcels/details`
reply in the shape the other units' live replies take without a postcode, with the Argentine
unit's country and offset: one `parcelHistory` entry per milestone with DPD's offset, no places,
and an empty `receiver` block.

- `delivered.json`: a parcel collected from a pickup point, with the `shipmentOriginalCode` the
  projection drops.
- `out-for-delivery.json`: a parcel out for delivery on its delivery day.
