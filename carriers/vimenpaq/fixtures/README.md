# Fixtures

Replies of `Consultas/RastreoGuia`, in the API's shape: fixed-width text fields padded with
spaces and the rows newest first. `not-found.json` is the reply for a number Vimenpaq does not
know: the guide's record left empty. `delivered.json` repeats its pickup row within seconds and
ends on a delivery comment that names who took the parcel and their identity card.
`in-transit.json` ends on the way to the branch.

In the JSON fixtures, numbers, names, identity cards, comments and clocks are invented.

`rastreo-*.html` are pages of ControlBox's tracking form, trimmed: external scripts and links are
dropped, the inline scripts are cut to the row template and the dictionary's not-found entries, and
developers' names are taken out of the comments. `rastreo-found.html` is Los Dorados Cargo's page,
in Latin-1, for the guide a screenshot on the firm's App Store listing shows.
`rastreo-found-500.html` is the page for the guide a screenshot of the DPS Tracking app shows
(https://apps.apple.com/us/app/id6470414436), served as HTTP 500 with an ASP error inside a comment
left open. `rastreo-not-found.html` is Los Dorados Cargo's answer for a made-up number, and
`rastreo-not-found-500.html` the answer of a host under `cbone.controlbox.net`, HTTP 500, in UTF-8
with Latin-1 bytes in a comment.
