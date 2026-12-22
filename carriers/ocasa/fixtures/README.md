# Fixtures

The replies follow the shape `api/tracking/search` gives for one number: the page's progress
steps, a header with the number, the parties and the address, the events newest first, each with
a clock, a sentence, a heading, a state and a motive, and the milestones. Header fields nothing
reads are left out.

- `delivered.json` is a public sample's reply, with two failed attempts before the delivery, whose
  sentence names the recipient.
- `delivered-english.json` is the same reply in the tracker's other language.
- `returned.json` is composed from the tracker's wordings: failed attempts, a delivery OCASA closed
  and the start of the return; one attempt is listed twice.
- `not-found.json` is the reply for a number the tracker does not hold: its number and nothing else.

Numbers, names, shops, addresses and centres are invented.
