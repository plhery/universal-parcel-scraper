# Fixtures

- `delivered.json`: synthetic. No Xinhongfu waybill has been seen, so the reply is the platform's layout
  with the firm's own row templates, as its portal's not-found reply lists them, filled with invented
  places, times, counts and plates, a placeholder signer (张三) and an invented number. The waybill
  record in `Data2` holds only the waybill and cargo numbers.
- `not-found.json`: the portal's reply for `1999999999`, an invented number, with the row templates
  in `Data4`, which name the staff who wrote them, emptied.
