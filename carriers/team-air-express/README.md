# Team Air Express

Team Air Express (Team Air Express Ltd, now registered as Team Multimodal Logistics Limited) is an air express
and freight firm in West Drayton, near Heathrow. Its site is teamair.co.uk. Select the carrier explicitly.

## How it works

1. `direct`: one `POST https://teamair.couriernavigator-secure.com/json/search/trackingdownload` with the number
   as `consign_note`, the search its Courier Navigator tracking page makes, without a login, cookie, CAPTCHA or
   browser.

The tracker runs on Courier Navigator, as [UBX UK's](../ubx-uk/README.md) does, and the adapter shares its
reader and status ids: the job must carry the number asked, an empty job list is read as not found, events keep
their wall clocks and are staged by their status id, and a job handed to another network hands on its forwarding
reference.

## Limitations

- No found reply has been seen, so the fixtures are synthetic, shaped as the page's scripts read the reply.

## Numbers

Team Air Express publishes no number format, and no public page shows one of its job numbers, so there is no
rule.

## Links

The tracking page on its Courier Navigator host opens numbers from its `consign_note` parameter. teamair.co.uk
links its tracker on this host. The `teamair-online` host serves the same page; links to it are not claimed.

## Testing

Set `TEAM_AIR_EXPRESS_TRACKING_NUMBER` and optionally `TEAM_AIR_EXPRESS_UNKNOWN_NUMBER` outside the repository
and run `npm run test:carriers:live -- carriers/team-air-express`.
