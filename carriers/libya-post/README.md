# Libya Post

Libya Post parcels use enabled universal providers. There is no dedicated adapter.

Libya Post (Libya Post Company, شركة بريد ليبيا) is Libya's national post, part of the LPTIC
holding. Its site is libyapost.ly.

## Numbers

Libya Post gives items UPU S10 numbers ending `LY`, as its tracker's example shows. Generic postal
detection handles these numbers, so no rule for Libya Post claims them.

## Why there is no adapter

Its tracker, on port 7040 of tracking.libyapost.ly, runs the UPU's IPS web tracker under Libya
Post's own Arabic pages, and answers without a session or CAPTCHA. For a number it does not hold
it shows the notice "لا توجد معلومات، يرجى التحقق من رقم البعيثة" ("no information, check the
item number") in place of the standard IPS page, so the standard page's layout cannot be assumed
for a found item either. The server draws that page and no script on the site describes it: the
form on libyapost.ly only sends the number there. No public number has shown a found reply, so
an adapter waits for one.

## Links

The IPS web page opens numbers from its `itemid` parameter.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
