# China Post

Tracks China Post's postal items (S10 numbers, those issued in China ending in `CN`)
through the guest trace API of China Post's EMS app. The adapter takes S10 numbers issued abroad too: the app
holds those China Post carries, such as an item another post sends to China, a commercial import it delivers
within China or a consignment handed to another post's network, and has "no information" on the rest, after
which no browser is asked. The hand-off from the sending post asks it about mail to China. Detection offers China Post for one such shape, `BZ…US` (`china-post-bz-us`), beside USPS, and
recognition asks. EMS items issued in China
(`E…CN`) are detected as China Post and read here too; the
[EMS adapter](../ems/README.md) reads the EMS Cooperative's tracker when EMS is
chosen. Domestic parcel waybills of thirteen digits starting `98` are read here too: the
app's service holds them behind a contact phone's last four digits, as it does other items it
knows, and 17TRACK files them under China Post. Thirteen digits are shared with several
carriers, so rule `china-post-domestic` only suggests China Post among them, and recognition
asks it. Other domestic 13-digit waybills are rejected before any request. `YY…CN` numbers are [YYpost's](../yypost/README.md), not China Post's. `ZS`, `ZC` and `ZA` numbers with eleven digits are China Post's too,
and the adapter takes them. Their first nine digits are an S10 serial, eight digits and their
check digit, which detection asks for. The app asks for a contact phone's last four digits;
the optional TRAWL browser instead reads the anonymous web preview after
character verification. No public sample is known, but every donated number with
these prefixes was China Post's, by its own service and a universal provider, so
detection selects China Post for `ZS` and `ZC` numbers (`china-post-zs`,
`china-post-zc`) without waiting for a recognition lookup. AuExpress's own waybills
are `ZA` and eleven digits too, and about one in eleven passes the check by chance,
so `china-post-za` only suggests China Post beside AuExpress and recognition asks.
No La Poste number of that length uses these prefixes. `PH`, `XA` and `NE` numbers with eleven
digits are China Post's in the same way: its app asks for the phone digits about one of each, and 17TRACK
files the `PH` and `NE` ones under China Post. La Poste's broad rule takes any two letters and eleven digits,
so `china-post-ph`, `china-post-xa` and `china-post-ne` only suggest China Post beside La Poste and recognition
asks. Any other pair of letters passes the check by chance one time in eleven, so a pair is added once the
app knows a number of it. The service
asks for the phone digits only about an item it holds, so that request makes the
number known. Source selection is covered in
[ROUTING.md](https://github.com/plhery/delivery-tracker/blob/main/docs/ROUTING.md);
provider results are in [COVERAGE.md](../../providers/COVERAGE.md).

A link to `ems.com.cn` names China Post for one of its own numbers in `mailNum`, the
parameter its tracking pages have long used, or in `TrackingNumber`; any other number
there is detected on its own. China Post's
express service is also known as China EMS.

## How it works

The web tracker on www.ems.com.cn sits behind a web application firewall and a
click CAPTCHA. A normal browser can reach the form, while plain HTTP can receive
a block page. Completing the character challenge permits an anonymous preview of
two scans from `/ems-web/mailTrack/queryTrack`; full history requires login. The
preview can show a later processing scan above a delivered scan, so its first
row alone does not establish the parcel's stage.

When the app is gated or unreachable, TRAWL submits one number through the blank web
form and solves its ordered-character challenge offline. It types the number:
the form drops a pasted value, and Camoufox fills a field by pasting. The helper
binds both the check and tracking requests to the whole number, then checks every returned
scan's number. It retains each scan's state label, code, local clock, text and
place, and the recipient's country. The web preview always sets `history_truncated`; phone and account dialogs are not
completed. A form that fails to initialise ends the lookup; reloading the page
rarely brought it back. The tracker's scripts and styles, which a fresh context
reads from China before the form appears, are kept between lookups as a browser
cache would keep them. HTTP recognition continues to use the app alone.
The app answers `ZS`, `ZC`, `ZA`, `PH`, `XA` and `NE` numbers and domestic `98` waybills only with its request for
the phone digits or "no information", never with a history, so tracking with TRAWL reads the
preview for them without asking the app first.

The character prompt is read one glyph at a time after removing coloured
interference lines; a whole-line read can omit required clicks. Other prompt
layouts retain the whole-line reader. The background matcher stays separate.
It first reads each character upright to a quarter turn with one reader: the
puzzle draws solid characters turned no further, and the other turns only add
false matches. An order that does not clearly lead the next one falls back to
the full read of every turn and colour. The carrier must accept the ordered
clicks before any preview is used.
A completed but unreadable prompt can use the widget's refresh once, consuming
the remaining puzzle in the existing two-puzzle limit. The helper waits for a
different puzzle to be displayed; worker failures and timeouts do not trigger
this recovery. The lookup keeps its original deadline.
Verification warnings distinguish unreadable prompts from unmatched positions
without retaining puzzle images, text or tokens.

China Post's EMS app (Android package `com.kun.ems`) looks up guests through
`https://ec.ems.com.cn/ect-web` without an account, cookie, CAPTCHA or browser,
and the China Post app hands tracking to the same backend. A lookup makes two
POST requests with the body `{"mailNo":"<number>"}`:

1. `/mail/getGisTraces/checkMail` opens the trace for the number. The app reads
   its `info`: 2 asks for the last four digits of the sender's or recipient's
   phone, sent to the trace as `phoneTailNumber`; 3 shows "no
   logistics information", and any other value opens the map. The adapter does
   the same.
2. `/mail/getGisTraces/subjection/v3` returns the mail record. Without a fresh
   check step it answers `600001`, so both calls belong to every lookup.

Each request carries `USER-CHANNEL: APP` and a `USER-SIGN` header: the Base64
HMAC-SHA256 of the path after `/ect-web`, followed by `?json=` and the exact
body. The key is compiled into the app's bundled web code and is the same for
every install; it is included with the maintainer's approval.
A refused signature (`签名验证失败`), a request to sign in (including the codes
`200001` and `200002`, which the app reads as an expired login), the
firewall's block page and a web page returned instead of JSON are reported as
challenges.

## Results

The record must name the requested number in `info.mail.mailNo`; any other
record is a schema error. A null `info` or a null, blank or empty mail record
is what the app shows as "no logistics information". It is reported as no
history: inconclusive, but an answer about the number rather than a failed lookup.
The check step already answers "no information" for a number China Post holds
nothing for, so the item's own record without a scan is reported as listed.
The guest preview's empty list can come without the number, so it is not.
Scans arrive oldest first and are returned newest first in the service's order,
not re-sorted. Each scan keeps its office, airport or country (`orgName`), its
scan code (`operationCode`) and a short text. An airline handover can name the
airline as its office (邮政航空); an airline is no place, so that scan has no
location. A destination office that names itself only by code (`orgCode`) is
placed in the destination country when the code is the country's own or a UPU
office of exchange code starting with it; airline handovers also use codes, so
no other code becomes a place. A country, as China Post names it in Chinese,
shows in English, and [`identity.ts`](identity.ts) lets such a scan take over
the row stored with the Chinese name.

Guests receive only the three newest scans. When `mailInfoCount` is larger than
the returned list, or is missing or unreadable while the list fills the guest
window, the result sets `history_truncated: true`, so a tracker with universal
providers enabled can still look for the full history. A history known to be
cut also gains its acceptance as the oldest event: the collector record's time
and office, earlier than every returned scan, under the app's own label
`已揽收`. The receiver country label becomes `destination_country` when it is a
Chinese country name, or a short name China Post writes (阿联酋), which lets
routing confirm the destination post's own history.

Stages come from the scan code. The coarse state label (`stateDesc`) is used
only for codes without a mapping. A delivery attempt (542) keeps its own stage,
even though its state label still reads "运送中". The presentation to import
customs abroad (486) is customs, like YunExpress's relay of it, whatever its
state label says. China's import customs scan an item from abroad under the codes
`C_003` to `C_010`, all labelled "清关中": the release (`C_008`) and the way on
(`C_003`) are transit, the taxes, the declaration and the documents they wait for
are customs. The encrypted `mailStateSign`
is not decoded: `stateDesc` carries the same state as readable text.
`statusMap` in [status.ts](status.ts) answers the app's review queue by scan
code, and by wording only when the wording is a state label: one that replaced
a scan's text or names the dated acceptance.

China Post words its scans in Chinese only, so known labels are shown in English, and
rows stored in Chinese take the English in place. A state label's English is its entry's
in [statuses.json](statuses.json); a scan text's, its bracketed places aside, is in
[status.ts](status.ts). The English is China Post's own where its relayed feed gives one,
else a provider's translation of the label, else a plain rendering. The estimate of the next arrival
keeps its date. An express parcel's scans, which call it a 快件 where mail's say 邮件, show the same
English. The code and the Chinese label still set the stage, and the map answers the English too. A
label without known English keeps its Chinese.

The newest scan sets the status, with one exception. Like the web preview, the
guest window can show a destination office's inbound processing scan above the
delivery, uploaded after the item was delivered: arrival at or departure from
its processing centre, departure from a transit office, or arrival at the
delivery office. The arrival at a pickup point counts too when its clock is not after
the delivery's. Such scans do not undo a delivered scan: the parcel stays
delivered under the delivery's text, while the events keep the service's order
and `last_update_local` keeps the newest scan's clock. Any other newer scan sets
the status, including one whose code is staged only by its coarse state label
and export customs at the destination, which starts a way back. A provider
history that holds the delivery and the later scan still replaces the guest
window, under China Post's status.

## Times

Each scan time is a wall clock without an offset, kept in `local_time`. China
Post dates its own scans on China's clock, and they gain that instant
(`time_zone_basis: carrier`). A landing follows the airline, on China's clock or the
airport's, and nothing in the scan says which: it is read on China's, except for an item
bound for Australia or New Zealand. There China's clock put a landing after the lookup that
returned it, so it is read on the destination's (`time_zone_basis: destination`), unless
that leaves less than five hours since the departure before it, too short for the flight:
that landing is a stop on the way. The app copies the destination post's
own scans on that post's wall clock, to the minute of the post's own record or
UPU's: arrival in the country, arrival at and departure from its processing centre, the import office of
exchange's hold, import customs' presentation, hold, charges to pay and release, arrivals at the
delivery office, rounds, deliveries, failed attempts, arrivals at and departures from a transit
office, items kept at the delivery office, arrivals at a pickup point and the handover to the carrier that flies the item on (codes
516, 459 to 463, 485 to 491, 493, 538, 542 and 562). Those keep the wall clock alone, which the shared clock step dates by
the destination it names, except Argentina's, which are on UTC
([Correo Argentino](../correo-argentino/README.md)), and Réunion's, which are on Paris's clock as in
[La Poste's own tracker](../la-poste/README.md), under an office named Réunion, France or nothing. A scan under one of these codes can come without an office first: it is read and placed at the
destination too, except a transit office's and the handover (488, 489, 538), which another country can write.
An item another post issued opens with that post's acceptance, collection (464) and departure from its office of exchange
(494), on its own wall clock to the minute: they are placed in its country and dated there, by the office's country code or
office of exchange code, or by the country the acceptance names. An import China Post took in itself keeps China's.
17TRACK and Track123 copy that acceptance with China's offset, and it is read the same way there, as are the customs' two
rows after it, the item sent to them and released, which name no place.
The web preview dates the destination post's scans on China's clock too: on that post's own, a
delivery or a round would fall after the preview showed it. A line can give a scan's day alone, at
midnight sharp: the row keeps the day without an hour. Because one history mixes these clocks, the catalog
timezone stays UTC with local clocks, and `last_update` is set only when the
newest scan is on China's clock.

## Delivery details

The notice of the day before a delivery (705, "邮件于…月…日投递") gives that day as the expected
delivery. No other scan names one.

A scan's status is the first clause of its text, or its state label when that clause names a
courier, a signer or an unrecognised bracketed value: a return to sender (711) reads "已退回",
shown as "Returned". A country alone in front ("波兰，到达口岸") gives way to the clause behind it, and
a text of two clauses the label table holds whole stays whole. A text naming a courier, a signer or a hotline is kept whole as the event's
`original_description`. The preview gives every scan's text, kept the same way.
A preview scan shows its state label, except where that label says less than the scan's text or code, or
something else. A finished clearance (出口清关完成, 目的国清关完成) still reads 清关中 there, and a processing
centre passed abroad (邮件到达处理中心, 邮件离开处理中心) or a transfer (目的地转运) reads 到达境外目的地, the arrival
in the country, which is one scan of its own (O_037).
[details.ts](details.ts) reads more from the texts:

- who took a delivered parcel (`signed_by`: "已代收【…】", "签收人：…"), or where it was left (`delivery_note`: "已投至【…】");
- the courier of the round and their phone, unless the item goes back to its sender. An item numbered `…CN` is
  sent abroad and has a round in China only on its way back, so it names none;
- the shop, station or locker a parcel waits at (`pickup_point`: "已派送至【…】", or "已代收【…】" under the label 已代收), which ends with who took it
  once the parcel moves on or goes back. A parcel left (已投至) at such a place or with a collection code waits
  there, though its label is a delivery's;
- each preview scan's place. Lines word it their own way: a town or an office ("Example Town DO"),
  one in brackets after the event ("Delivered【Example Town】"), or the postcode of the delivery
  ("SW1A 1AA DELIVERED"). A place that only repeats the event or tells a step, or is "AIR" or "customs",
  leaves the country the text names, and a country's code beside itself shows the country once. A country
  in such a step ("澳大利亚 Customs Clearance Completed") is the place where the text names none, unless the
  recipient's is another.

The app masks the recipient's town in the item's record, but each scan abroad holds it beside its own
place (`arrivalCity`), with the region written right before it without a space. It is the
`receiver_address`; a value in Chinese or in capitals alone is not read. The item's product, such as
"e邮宝", is the `service_name`.

A delivery logged after a return to sender, as at an office in China for an item bound abroad, is
the return delivered to its sender and reads returned.

## Limitations

- "暂无物流信息" (no logistics information) answers unknown, unscanned and
  expired numbers alike, and also real registered (`R…CN`) and `U…CN`
  letter-post items this backend does not serve. It is no history, inconclusive
  and never not found. Tracking with TRAWL also asks the anonymous web preview
  after this answer; HTTP recognition stays inconclusive without opening a browser.
- Without TRAWL, a request for the phone digits ends as `input_required`.
- An item behind the phone digits costs a browser preview on every check, so
  the catalog asks for a refresh at most hourly.
- Full history needs a signed-in account: `subjection/v2` answers guests with
  "请登录后再查询" (sign in first), and the web channels ask for a user token.
  Accounts are not used. The WeChat page's slider route
  (`/common/getSlider`, then `subjection/v4`) returns the same three-scan window.
- The EMS partner API requires issued customer credentials and is not used.

## Testing

Fixtures are synthetic. The live test checks that an unused, well-formed number
stays inconclusive, which also shows that the signature is accepted. It runs a
positive lookup when `CHINA_POST_TRACKING_NUMBER` is set outside Git, and checks
the phone request when `CHINA_POST_GATED_NUMBER` names a number the service gates:

`CHINA_POST_TRACKING_NUMBER=<number> npm run test:carriers:live -- carriers/china-post`

Set `CHINA_POST_WEB_NUMBER` and `FLARESOLVERR_URL` to check the browser preview.
