# Yunant Logistics

Tracks Yunant parcels on the lookup of its own tracking page.

Yunant Logistics (云蚁物流) is a Chinese cross-border logistics company. Its site is yunant56.com.

## How it works

1. `direct`: one POST, as the tracking page at `https://www.yunant56.com/track` sends it, with no
   key, cookie or CAPTCHA: the number alone as `nos` to `https://www.yunant56.com/api/track`.
2. `retry`: one more try when a request fails to reach the tracker or hangs. The first try gets half
   of the budget.

The reply has an item per number. An item with `found` false is not found; one the tracker marks as
an error, a reply without the number's item and a reply that is not `ok` are inconclusive, and
`UPSTREAM_DOWN` is an unavailable tracker. A number the reply lists as skipped has a format the
tracker refuses. The page takes up to ten numbers at once; the adapter asks for one.

## Notes

- Scans are read as the page reads them: the status, the time and the place. A scan listed twice
  is kept once.
- A scan's time without an offset keeps its wall clock in `local_time`: the tracker does not say
  which zone it is in.
- Scans are free text in Chinese or English, staged by the shared wording rules; the page's own
  delivered wording counts as a delivery.
- The item names the destination, kept when it is a country, the line (`channel`), kept as the
  service, and the last-mile number (`transNo`). The result names the last-mile carrier when the line's name holds a carrier the catalog knows and the number fits one
  of its formats.

## Limitations

- No public number has shown a found reply: the parser follows the tracking page's script, and its
  found fixture is synthetic.
- The tracker has no ETA, weight, sender, recipient or signatory.

## Numbers

No public page shows a Yunant number, so there is no rule. The adapter takes 6 to 40 letters and
digits with a digit.

## Links

The tracking page reads numbers from its `nos` or `no` parameter and searches on load.

## Testing

Set `YUNANT_TRACKING_NUMBER` (and `YUNANT_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/yunant`.
