# GCX

Tracks GCX's history of a parcel through its anonymous tracking form.

GCX (Global Courier Express) is an Israeli e-commerce import courier: it clears parcels through customs at
the airport and delivers them across Israel, often through a delivery company. Its site is gcx.co.il.

## Retrieval

GCX's tracking page frames an ASP.NET WebForms page, `info.gcx.co.il/gcx_event/Default.aspx`. One `direct`
step reads the form, then posts the number back in `tbHAWB_NUM` with the form's hidden state and its
`BtnTrack` button. The page refuses a post without that state, so both requests are needed; no cookie is.

The answer must echo the whole requested number in its form. Only its "Could not find HAWB" message
establishes absence. A page without the form, a form without an answer, an error page and a verification
page keep their failure kinds.

Each scan comes worded in English and Hebrew. The adapter keeps the English wording and stages either
from statuses.json. The page dates scans with Israel's wall clock and no offset, so they stay local clocks.
The table lists the newest scan first, and scans of one second keep that order.

The page names the delivery company that took the parcel over, with a link. The adapter names it as the
delivery carrier only when the catalog knows it under that name and the link does not point to another
carrier. The origin country the page shows is left out.

## Network access

The tracking host answers only Israeli networks. Consumers outside Israel supply an appropriately routed
`fetcher` through the adapter environment; proxy credentials stay with the consumer. No account, token,
browser or CAPTCHA is needed. A request through such a route can take several seconds, so the step has a
20-second budget by default.

## Numbers

Recipients print GCX numbers as `SN` and seven digits, sometimes with the brand in front as `GCX-SN…`.
The tracker finds such a number only without the brand, which the adapter drops. Other carriers share
the bare shape, so there is no rule.

## Links

Its tracker has no address for a single number, so no link names it.

## Testing

Set `GCX_TRACKING_NUMBER`, optionally `GCX_UNKNOWN_NUMBER`, and `GCX_PROXY_URL` outside Git, then run:

```sh
npm run test:carriers:live -- carriers/gcx
```
