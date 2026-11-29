# Fixtures

- `search.html`: the platform's search page for the Kuaidi100 test waybill in `numbers.json`, whole but for its
  line endings. It frames the waybill's detail page by the waybill's id.
- `delivered.html`: that detail page, whole but for its line endings. Its signer fields are empty on the page; the
  destination branch's name, office phone and address are the firm's.
- `not-found.html`: synthetic, written by hand from `search.html`: the message line set to the platform's words for
  an unknown number, 该运单号无数据！, the frame hidden without a source as the platform renders it, the number
  replaced with an invented one out of the firm's shape, and the page's form state emptied.
