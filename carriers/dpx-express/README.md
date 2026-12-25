# DPX Express

DPX Express (地平线速运物流有限公司) runs cross-border e-commerce lines from its head office in Shenzhen, with branches
in Russia and Europe, including Wildberries parcels. Its site is dpx-express.com.

## How it works

1. `direct`: one `POST https://www.dpx-express.com/rms/api/track/query` with
   `{"trackingNos":["{number}"],"ticket":null,"randstr":null}`, as the site's package tracking page sends it, with no
   cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- A number the firm does not hold leaves the reply's `data` empty: only that is not found. `success` false is
  inconclusive, and a reply whose parcels do not carry the number asked is refused.
- The site can ask for a Tencent CAPTCHA ticket first (`errMessage` "need_ticket"). The adapter does not solve it and
  reports a challenge.
- The page looks a parcel up by its own or its agent's number. Its routes are read as the page reads them: each
  keeps its wall clock in `local_time`, its city and its Chinese wording. The page shows a warehouse code as China;
  the adapter leaves such a route without a place. For a Wildberries parcel the page words the hand-over to the agent's
  warehouse itself, and so does the adapter.
- The agent's number is not kept: no found reply has shown what it holds, or whose number it is.

## Limitations

- No DPX Express parcel has been seen found: the found reply is read as the tracking page reads it, and routes are
  staged by the shared wording rules. The live check covers the route and its not-found answer.
- No delivery estimate or weight.

## Numbers

No public page shows a DPX Express number, so there is no rule and detection never offers the carrier: parcels reach
it by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and
hyphens, joining a number typed in groups as the page does.

## Links

The page reads a `trackingNo` parameter of letters and digits only, which would cut a number with a hyphen, so the
catalog gives no tracking link.

## Testing

Set `DPX_EXPRESS_TRACKING_NUMBER` (and `DPX_EXPRESS_UNKNOWN_NUMBER` for the not-found answer) outside the repository
and run `npm run test:carriers:live -- carriers/dpx-express`.
