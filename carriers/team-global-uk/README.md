# Team Global

Team Global (Team Global Limited) is a time-critical express and air freight firm in Colnbrook, near Heathrow.
It is not Team Global Express, the Australian carrier. Its site is teamdeliver.com. Select the carrier
explicitly.

## How it works

1. `direct`: one `POST https://teamglobal.couriernavigator-secure.com/json/search/trackingdownload` with the
   number as `consign_note`, the search its Courier Navigator tracking page makes, without a login, cookie,
   CAPTCHA or browser.

The tracker runs on Courier Navigator, as [UBX UK's](../ubx-uk/README.md) does, and the adapter shares its
reader and status ids: the job must carry the number asked, an empty job list is read as not found, events
keep their wall clocks and are staged by their status id, and a job handed to another network hands on its
forwarding reference.

## Limitations

- No found reply has been seen, so the fixtures are synthetic, shaped as the page's scripts read the reply.

## Numbers

Team Global publishes no number format, and no public page shows one of its job numbers, so there is no rule.

## Links

The tracking page on its Courier Navigator host opens numbers from its `consign_note` parameter.
teamdeliver.com links the same tracker under its older name, `teamglobal-online.couriernavigator.com`, whose
links are read too.

## Testing

Set `TEAM_GLOBAL_UK_TRACKING_NUMBER` and optionally `TEAM_GLOBAL_UK_UNKNOWN_NUMBER` outside the repository and
run `npm run test:carriers:live -- carriers/team-global-uk`.
