# Mark 3 International

Mark 3 International (Mark 3 International Limited) is a customs broker and logistics firm in Colnbrook, near
Heathrow. It clears and delivers cross-border shipments for postal operators, couriers and online shops. Its
site is mk3i.com. Select the carrier explicitly.

## How it works

1. `direct`: one `POST https://mark3.couriernavigator-secure.com/json/search/trackingdownload` with the number
   as `consign_note`, the search its Courier Navigator tracking page makes, without a login, cookie, CAPTCHA
   or browser.

The tracker runs on Courier Navigator, as [UBX UK's](../ubx-uk/README.md) does, and the adapter shares its
reader and status ids: the job must carry the number asked, an empty job list is read as not found, events
keep their wall clocks and are staged by their status id, and a job handed to another network hands on its
forwarding reference.

## Limitations

- No found reply has been seen, so the fixtures are synthetic, shaped as the page's scripts read the reply.

## Numbers

Mark 3 International publishes no number format, and no public page shows one of its job numbers, so there is
no rule.

## Links

The tracking page on its Courier Navigator host opens numbers from its `consign_note` parameter. Its Courier
Navigator host is styled as the firm's own site.

## Testing

Set `MARK_3_INTERNATIONAL_TRACKING_NUMBER` and optionally `MARK_3_INTERNATIONAL_UNKNOWN_NUMBER` outside the
repository and run `npm run test:carriers:live -- carriers/mark-3-international`.
