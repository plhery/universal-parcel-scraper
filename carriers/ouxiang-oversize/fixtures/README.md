# Fixtures

Replies of `POST https://sys.chaodajian.com/cloud/app/tms/transit/api/WebsiteApi?op=Track` with
`key_word=<number>,`, the lookup the guest tracking view of Ouxiang's TMS asks.

- `waybill.json` is synthetic: no Ouxiang number is public. It follows the layout the view's script,
  [app.be8fab0c6db10de5b6b7.js](https://sys.chaodajian.com/static/js/app.be8fab0c6db10de5b6b7.js), reads and draws:
  `tracks` with `key_name`, `ref_no`, `customer_order`, `channel_entity`, `country`, `review_state` and `track`, whose
  rows carry `track_time`, `site.code`, `review_state.key_name`, `remark` and `attachment`, with invented numbers,
  wordings, places and dates.
- `not-found.json` is the live reply for an invented number.
