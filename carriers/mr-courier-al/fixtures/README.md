# Mr. Courier fixtures

Replies of the back office's `GetTracking` call, which Mr. Courier's tracking page makes.

- `found.json`: synthetic, in the layout the tracking page's script reads: `success`, and each row's date and
  message under `result.Details`. The dates' layout and the messages are made up; no reply with a history is known.
- `not-found.json`: the service's reply for `ZZ00000001`, an invented code.
