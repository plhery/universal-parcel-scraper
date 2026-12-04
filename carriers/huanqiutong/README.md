# Huanqiutong

Huanqiutong (深圳市环球通物流有限公司, HUANQIUTONG) is a Shenzhen forwarder. Its site is www.globalnetcn.com, whose order
query page links the tracker.

## How it works

1. `direct`: one `POST http://47.112.98.253:8007/cms/tracking` with `{"order_numbers":["{number}"],"uuid":""}`, as the tracking
   page its site links sends it, with no cookie, token or slider check: the page's config turns the check off. The
   page names that API base in its `/static/config.js`.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

The tracker is 宇腾 (yutengsoft) forwarder software. The request, the reply's checks and the reading of its rows are
in the shared reader, [`yuteng.ts`](../europai/yuteng.ts), which [Europai](../europai/README.md) also uses.

## Notes

- A number the firm does not hold comes back as an empty list: only that is not found. An error object or a locked
  answer is inconclusive, and a reply whose waybills and pieces do not carry the number asked is refused.
- Rows give no zone: each keeps its wall clock in `local_time`.

## Limitations

- No Huanqiutong shipment has been seen found: the found reply is read as the tracking page reads it, and rows are
  staged by the shared wording rules. The live check covers the route and its not-found answer.
- No place, delivery estimate or weight.

## Numbers

No public page shows a Huanqiutong number, so there is no rule and detection never offers the carrier: parcels reach
it by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

The tracking page searches the number in its fragment's `order` parameter. The page and its API are served over
plain HTTP only, on a bare address.

## Testing

Set `HUANQIUTONG_TRACKING_NUMBER` (and `HUANQIUTONG_UNKNOWN_NUMBER` for the not-found answer) outside the repository
and run `npm run test:carriers:live -- carriers/huanqiutong`.
