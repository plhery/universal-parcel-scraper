# Fixtures

- `not-found.txt`: the stream `POST https://cxc.hk/api/track/order_track` answered for an invented number with an
  accepted picture code, as received.
- `refused.txt`: its answer to a wrong picture code.
- `found-synthetic.txt`: no CXC waybill has been seen found under a public number, so this is synthetic: a stream in
  the fields the tracking page's script (`/static/js/6.*.js` on cxc.hk) reads, with invented values.
- `captcha-*.png`: pictures `GET https://cxc.hk/api/captcha/generate` served, named by the code the tracker accepted
  for them.
