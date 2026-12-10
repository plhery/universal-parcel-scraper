# SkyNet France

SkyNet France is an express carrier of the Sterne group based in Le Blanc-Mesnil near Paris, carrying
international express shipments through the SkyNet network and national express deliveries for
businesses. ParcelsApp lists it as SkyNet France., with its site, www.skynetfrance.fr.

## Numbers

An archived lookup on its tracker shows a waybill of FR, nine digits and HD, but no public page states
the layout, so detection has no rule and the adapter answers when SkyNet France is chosen.

## Retrieval

The adapter asks the page the home page's tracking form opens,
`www.skynetfrance.fr/tracking.php?par_awb=<waybill>&par_ref=&par_ref_dest=`, which draws its answer on
the server without a session or CAPTCHA. The rows come newest first, each a day, a wall clock, the
status in French and again in English, a station and a note. The page does not echo the waybill; it
answers only a whole waybill, in any case, so a shortened one gets nothing. For a waybill it does not
hold, the tracking panel has no table and no notice, which the adapter reads as not found.

The adapter keeps each row's French status and its station, a code such as PAR or a country, and
stages the rows by their French status (`statuses.json`), with the shared wording rules on the English
then the French for a status the map does not know. The note column names a driver's login, a scan
count or a signing remark, so the adapter leaves it out.

There is no recognition: the page does not name the waybill it answers, and no rule offers it.

## Links

The tracking page opens the waybill from its `par_awb` parameter.

## Testing

```sh
npx vitest run --config vitest.carriers-live.config.ts carriers/skynet-fr/adapter.live.test.ts
```

`SKYNET_FR_TRACKING_NUMBER` replaces the public sample, and `SKYNET_FR_UNKNOWN_NUMBER` the invented
waybill.
