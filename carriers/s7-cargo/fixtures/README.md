`found.json` is synthetic: an invented air waybill in the layout the tracking page's script renders from
`GET /api/cargo-tracking/421-<serial>` (`number`, `from`, `to` and `stages` with `date`, `status`, `city`, `iata`,
`pieces` and `weight`), with placeholder wordings, places and dates. No public waybill is known to show a real reply.
For an invented waybill S7 Cargo answers HTTP 204 with an empty body, which the tests build inline.
