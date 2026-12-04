# Credifin fixtures

Replies of the tracker's public API at `thegroup.credifin.com.ar/public/api`.

- `guia-found.json`: synthetic, in the layout of the fields the tracking page's script reads: the tracking
  code, the packages' labels, and placeholder sender, recipient and destination branch details.
- `guia-not-found.json`: the `/guia/` reply (HTTP 404) for `120212210000000019`, an invented number.
- `seguimiento-found.json`: the events of the archived public sample in `numbers.json`, from
  `https://web.archive.org/web/20250416212129/https://api.credifin.com.ar/api/track/120212210008415430`,
  in the current `/seguimiento/` envelope, without the archived receipt's personal details.
- `seguimiento-empty.json`: the `/seguimiento/` reply for the same invented number.
