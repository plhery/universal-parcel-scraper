# Fixtures

- `in-transit.json`: the portal's reply for the Kuaidi100 example waybill in `numbers.json`. Its rows
  keep their clocks and wordings. The waybill record in `Data2` keeps only the waybill and cargo
  numbers, without the shipper's and consignee's names and phones, the truck and the firm's phone;
  the branch contacts in `Data3` and the page template in `Data4` are null.
- `not-found.json`: the portal's reply for `1999999999`, an invented number, with its page template
  in `Data4` emptied.
