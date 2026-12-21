# Fixtures

- `found.html`: a synthetic page in the layout the tracker returns for an air waybill it knows,
  for the made-up `880-12345675`: the route, goods and weights, and one scan.
- `not-found.html`: the layout the tracker returns for an air waybill it does not know: an empty
  tab and the contact line.
- `no-data.html`: the layout the tracker returns when it says it could not get the air waybill's data,
  renumbered to the made-up air waybill.
- `refused.html`: the layout the tracker returns for a verify code it refuses.
- `captcha-NZME.jpg`, `captcha-EKUV.jpg`: verify code pictures the tracker serves, named by their code.
