# Fixtures

The site's query page, without its head scripts and stylesheets. The firm's hotline is replaced by
zeros and the ASP.NET view state, which encodes the hotline and the rows, by a synthetic value.

- `form.html`: the page as a GET returns it, with the form the adapter posts back.
- `delivered.html`: the page's answer for the Kuaidi100 example waybill in `numbers.json`. The rows
  keep their clocks and wordings.
- `not-found.html`: the page's answer for `10099999917`, an invented number: the picture
  `images/myxx.png`, which reads 没有任何信息…, in place of the grid.
