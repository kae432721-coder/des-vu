# Tests

Two checks, no framework.

```bash
npm install          # playwright, the only dev dependency
npx playwright install chromium
npm test
```

**`parity.mjs`** is the important one. The three export formats are parsed
twice — in Python for the command line, in JavaScript for the browser — because
there is no way to share one parser across both without a runtime dependency.
That duplication is the weakest seam in the project, so this test runs both
over identical fixtures and fails if one message differs in timestamp, side,
platform, flags, sender or text. It drives the JavaScript parser inside real
Chromium rather than a DOM shim, since `engine.js` relies on `DOMParser`.

**`smoke.mjs`** compiles an archive from the fixtures, opens it, and checks that
it boots, virtualises, searches, recomputes when the session gap changes,
collapses and expands a shared reel caption, survives a scroll to the end,
renders in both themes and at phone width, and logs no console errors.

**`make_fixtures.py`** generates the synthetic exports. They deliberately
include the cases that were once bugs: two overlapping WhatsApp backups, both
people sending "ok" in the same minute, a dated line with no sender, a
multi-line message, Telegram `joined` blocks with no repeated sender, a service
row, Instagram's Latin-1 mojibake, a shared reel with a long caption, and a long
typed message that must *not* be mistaken for a share.

They are synthetic, which is their limitation: they test the formats as
understood here, not every quirk a real export can contain. If you hit an export
that parses badly, the most useful thing you can do is add a reduced version of
it to `make_fixtures.py`.
