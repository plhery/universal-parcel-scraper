# Fixtures

- `delivered.json`: the portal's reply for the Kuaidi100 test waybill in `numbers.json`. Its rows
  are whole. In the waybill record in `Data2`, the shipper's and consignee's names, phones, firms and
  address and the person who collected the freight are placeholders (李四, 张三, 13800000000,
  13900000000, 发货单位, 收货单位, 收货地址), and the branch's mobile in `Data3` is 13600000000. The
  page template in `Data4` keeps each row template's id, module and wording, without its staff
  fields.
- `not-found.json`: the portal's reply for `2099999991`, an invented number, with the page template
  trimmed the same way.
