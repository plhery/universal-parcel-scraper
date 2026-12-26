# Iran Post

Iran Post parcels use enabled universal providers. There is no dedicated adapter.

The Islamic Republic of Iran Post Company runs the national post of Iran.

## Numbers

Domestic parcels carry 24-digit codes, seen in lookups saved from the official tracker. The code
opens with the five digits of the office that took the parcel, then gives the day in the Iranian
calendar as two digits of the year and three for the day of the year. A serial number that starts
with 0 follows, and the last three digits name the service. Other carriers print 24-digit
barcodes too, and a few of InPost's fit this layout, so the rule offers Iran Post first without
naming it. Service numbers seen only a few times are left out of the rule. International items
carry UPU S10 numbers ending in IR, which generic postal detection handles.

## Why there is no adapter

Its tracker at `tracking.post.ir` answers connections from Iranian networks only, and its search
form asks for an image CAPTCHA. It keeps a parcel's history for six months.

## Links

The tracker at tracking.post.ir reads the number from the `id` parameter, on its root page and
on the older `search.aspx` page, and loads the history after the page opens. The root page
address opens one parcel.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
