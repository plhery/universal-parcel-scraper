# Chenhang International

Tracks shipments of Chenhang International (Huizhou Chenhang International Freight Forwarding Co., LTD), a Guangdong
freight forwarder shipping by air, sea, rail and truck from China, with duties paid (DDP), Amazon FBA delivery and
express courier services. Its site is chenhangyt.com.

## How it works

1. `direct`: one form `POST https://www.i-oms.cn/oms-web/batchTimeTracking/1.0` with `head`, the tracking page's fixed
   client header, and `body`, the number with the firm's code `CHYT`: the request the i-oms (哲盟) tracking page makes
   when the site's Tracking button opens it. No session, key, CAPTCHA or browser.
2. `retry`: one more request when the first fails to reach the lookup or hangs. The first gets half of the budget.

## Notes

- i-oms hosts many forwarders. The firm's code comes from its own site's Tracking link; the lookup answers an unknown
  code the same way as an unknown number, so the code itself cannot be confirmed without a found shipment.
- `result_code` 0 with no order is not found, the answer the page shows as 没有查询到数据. Any other code, such as the
  20033 of a request without a number, is an unfinished lookup.
- Only an order whose order, reference, waybill or transfer number is the number asked is read. A row is the `status`
  wording the page shows, on its scan clock; the page shows the upload clock instead when there is one.
- The reply names no zone and rows abroad can come on the destination's clock, so a clock without an offset stays a
  wall clock. Rows are staged by the shared wording rules; the firm's own wordings have not been seen.

## Limitations

- No Chenhang shipment has been seen found under a public number: the found reply is read in the layout the tracking
  page's script reads. The live check covers the route and its not-found answer.
- The transfer number (转单号码) is not returned: the page does not say which carrier it belongs to.
- No delivery estimate or weight.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier: parcels reach it
by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

The portal link opens the i-oms tracking page with the number and the firm's code; the page looks the number up. The
i-oms host is shared, so a pasted link is read as this carrier's by the firm's code alone.

## Testing

Set `CHENHANG_INTERNATIONAL_TRACKING_NUMBER` (and `CHENHANG_INTERNATIONAL_UNKNOWN_NUMBER` for the not-found answer)
outside the repository and run `npm run test:carriers:live -- carriers/chenhang-international`.
