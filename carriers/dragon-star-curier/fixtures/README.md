# Fixtures

The pages follow DSC's tracker at `dragonstarcurier.ro/tracking-awb?awb={number}`, trimmed to
its tracker content.

`returned.html` is the page of the returned sample in [`numbers.json`](../numbers.json): the search
form, then the result section with the AWB number, the progress bar, the Delivery details and the
Delivery history, newest first. `not-found.html` is the page with the tracker's notice for a number
it holds nothing for.

`in-transit.html` gives the same page to a parcel between hubs, with one scan repeated.
No delivered parcel was seen live, so `delivered.html` uses the Romanian word for delivered as
its phase and last scan, followed by a recipient's name and phone number, to check that neither
is kept. Numbers, places, clocks, the name and the phone number are invented in both.
