# GESWL Express

GESWL Express parcels use enabled universal providers. There is no dedicated adapter.

GESWL Express (上海翼速国际物流有限公司) is a Shanghai forwarder founded in 1997 that ships from China to Japan,
where Japanese carriers deliver. ParcelsApp and 17TRACK list it as ZCE.

## Numbers

Its own FAQ says its waybill numbers have twelve characters without saying which, and its tracker has found
no public one. Twelve digits would overlap Japan Post, Yamato and Sagawa, so there is no rule.

Universal providers file waybills of ZCE, two letters, ten digits and YQ under ZCE, and
[TrackShip's GESWL page](https://trackship.com/shipping-provider/geswl-express/) gives one as its example. GESWL's
tracker counts such waybills only under "その他", without tracking, so nothing shows that GESWL issues them and that
layout gets no rule either.

## Why there is no adapter

The search box on geswl.com opens
`www.geswl.com:8088/ld_express//businessExpressController.do?gotrack&ids={number}`, an open page drawn on the
server for up to 20 numbers. An unknown number leaves the result section empty and is only counted under "その他".
The page's script only shows and hides the result blocks by the prefix of their ids, one prefix for each status tab,
so it does not show how a found number's rows are drawn, and no public number or archived lookup shows a found
reply. A second tracker covers its AliExpress line.

## Links

The tracking page opens numbers from its `ids` parameter.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
