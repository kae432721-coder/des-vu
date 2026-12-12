# dés vu

Turn years of chat exports — WhatsApp, Instagram, Telegram, scattered across a
dozen overlapping backups — into **one searchable, analysed, self-contained HTML
archive** that works offline forever.

Two ways in, one result:

- **In the browser.** Drop the files on the page. Parsing and analysis run in the
  tab; nothing is uploaded, because there is no server.
- **From a terminal.** `python des_vu.py -i ~/Chat -o archive.html`. Standard
  library only, so it runs on Termux with nothing to install.

Both paths produce the same archive, because they share the same rendering and
the same statistics engine.

---

## Quick start

### Browser

Open the deployed page (or `index.html` over any local server), drop your
exports in, tick which sender is you, and press **Open the archive**. Use
**Download standalone archive** to keep a single HTML file.

```bash
# to run it locally
python -m http.server 8080
# then open http://127.0.0.1:8080/
```

### Command line

```bash
git clone https://github.com/<you>/des-vu.git
cd des-vu

# 1. see which sender names are in your exports
python des_vu.py -i ~/Chat --list

# 2. compile, telling it which names are yours
python des_vu.py -i ~/Chat \
  --me "My WhatsApp Name" "my_ig_handle" "My TG Alias" \
  --my-alias "You" --them "Them" \
  --gap 6 -o archive.html
```

`des_vu.py` needs the `assets/` folder beside it — clone the repository rather
than copying the single file.

#### Flags

| Flag | Default | What it does |
|---|---|---|
| `-i, --input` | required | files, globs, folders or `.zip` exports |
| `--me` | guessed | every display name across apps that is you |
| `--my-alias` | `You` | label for your side |
| `--them` | most frequent other | one label for every other sender |
| `--gap` | `6` | hours of silence that start a new conversation |
| `--date-order` | auto | force `DMY` / `MDY` / `YMD` |
| `-o, --output` | `des_vu_archive.html` | where to write the archive |
| `--json` | — | also dump the raw payload |
| `--list` | — | print senders and file stats, then stop |

---

## What you get

**Chronicle** — a virtualised reader over the whole history. Messages from
different apps in the same minute are *not* interleaved: each platform is
clustered into collapsible session blocks laid along one chronological spine.
Search highlights in place, with next/previous navigation.

**Cadence** — who texted first, measured five ways (first message of the day,
and after 3 / 6 / 12 / 24 hours of silence); median, mean and 90th-percentile
reply latency; double-texting runs; and the longest silences with the line that
broke each one.

**Rhythms** — a 7×24 weekday-by-hour heatmap, topic intensity by month, hour or
weekday, and a calendar of every day in the archive.

**Lexicon** — word and phrase frequency with English and Hinglish stopwords
removed, emoji counts, and *signature words*: the vocabulary each side reaches
for more than the other, scored as a log-odds z-score with an informative
Dirichlet prior rather than a raw ratio, so a word used four times does not
outrank a genuine habit.

**Sources** — the deduplication ledger: what each file contributed, which
duplicates were dropped, and how every raw sender name was mapped.

Everything is live. Change the session gap, swap the two sides, or edit the
topic list, and all of it recomputes — chunked, with a progress bar, so the tab
never freezes.

Shared reels and posts arrive as their whole caption. Those collapse to
*sent a reel* plus an opening fragment, with the full text one click away;
search still matches inside a collapsed caption and opens it on a hit.

---

## How it works

```
exports (.txt / .html / .json / .zip)
        │
        ▼
  parsing + normalisation          des_vu.py  ·  assets/engine.js
  dedup key = platform | minute | sender | normalised text | intra-minute seq
        │
        ▼
  compact payload  { names, participants, bundles, msgs[] }
        │
        ▼
  analytics in the browser          assets/analyze.js
        │
        ▼
  virtualised UI                    assets/ui.js  ·  assets/desvu.css
```

Three deliberate choices:

**Analytics live in one place, in JavaScript.** The command line parses and
emits; the browser derives every statistic at load time. There is no second
implementation to drift out of step, and the archive can re-derive everything
when you change a parameter.

**Timestamps are wall clocks encoded as UTC.** Chat exports print local time
with no offset. Storing a real epoch would make an archive compiled in Kolkata
show different clock times when opened in Berlin. Every reader uses `getUTC*`
accessors, so the times you saw on your phone are the times you see here.

**The layout measures itself.** The virtual scroller estimates row heights,
then corrects them against what actually rendered, adjusting scroll position so
nothing jumps under you. Around 30 DOM nodes stay live regardless of archive
size.

### Measured, not assumed

A 120,000-message archive spanning 3,565 days, opened at phone width with the
CPU throttled 4× to stand in for a mid-range handset:

| | |
|---|---|
| compile (`des_vu.py`) | 1.7 s, 183 MB peak, 5.1 MB archive |
| browser boot, including the full analysis | 2.8 s, behind a progress bar |
| JavaScript heap once open | 23 MB |
| live DOM nodes | 24 |
| search across every message | 363 ms |
| date records built | 3,565, not 120,000 |

That last row is the one that matters: building a date record per *day* rather
than per message is what keeps the heap at 23 MB.

---

## Tests

```bash
npm install && npx playwright install chromium
npm test
```

`tests/parity.mjs` is the one that matters. The three formats are parsed twice —
Python for the command line, JavaScript for the browser — and that duplication
is the weakest seam in the project. The test runs both over identical fixtures
and fails if one message differs in timestamp, side, platform, flags, sender or
text. It found two real bugs the first time it ran.

`tests/smoke.mjs` compiles an archive, opens it in Chromium, and checks that it
boots, virtualises, searches, recomputes, collapses a shared caption, scrolls to
the end, renders in both themes and at phone width, and logs nothing to the
console. See [tests/README.md](tests/README.md).

---

## Fixes in 3.0 over the earlier build

| Problem | Effect | Fix |
|---|---|---|
| Dedup key omitted sender and platform | Two people saying "ok" in the same minute collapsed into one; the second was silently dropped as a duplicate | Key is now `platform \| minute \| sender \| text \| seq` |
| Backslashes inside f-string expressions | `SyntaxError` on Python 3.11 and earlier — the file would not even parse | Patterns hoisted to module constants |
| `parse_multiplatform_file` defined three times | The last definition won and had no JSON branch, so `result.json` and Instagram JSON were read as empty | One parser per format, dispatched by content sniffing |
| Dated lines with no `Sender:` | "Messages are end-to-end encrypted", subject changes and other notices were appended to the previous message body | Recognised and skipped |
| Date order decided by the first ambiguous date | `05/04` could silently become the wrong month for a whole file | Voted across every date in the file; `--date-order` overrides |
| Final message burst never closed | The last double-texting run in the archive was never counted | Burst closed after the loop |
| Long silences only recorded above the session gap | Setting `--gap 36` hid every silence | Silences computed independently of the gap |
| Search highlighted the escaped HTML | Queries containing `&` or `<` never matched | Highlighting runs on the raw string, escaping each fragment |
| `\b` word boundaries on Devanagari | Hindi keywords never matched a topic | Unicode-aware boundaries, with an ASCII fallback |
| Emoji matched by a hand-rolled range | ZWJ sequences and skin tones were split into fragments | `\p{Extended_Pictographic}` with sequence grouping |
| Nested markup inside a message body | Non-greedy regex stopped at the first `</div>`, truncating messages | Depth-tracking block parser (Python) / `DOMParser` (browser) |
| Blind Latin-1 → UTF-8 repair | Clean text could be mangled | Applied only when the mojibake signature is present |
| Heatmap labels in a fixed ink | Dark text on dark fills at the deep end of the ramp | Label ink flips with the ramp step and the theme |
| Google Fonts `@import` in a file claiming zero network requests | The "offline" archive phoned home | System font stacks only |

### Fixed in 3.1

| Problem | Effect | Fix |
|---|---|---|
| Mojibake repair tested only 2- and 3-byte UTF-8 lead bytes | Every emoji in an Instagram JSON export stayed broken, and emoji counts were wrong | Lead-byte class widened to `U+00C2–U+00F4` |
| Instagram nests the author inside the message body | The browser parser glued the sender's name to the front of every Instagram message; the Python parser did not, so the two disagreed | Author and timestamp subtrees removed before reading the body — caught by the new parity test |
| Reply latency was capped by the session gap | Changing a control labelled "6h gap" silently moved median reply speed | Replies have their own window, independent of the gap |
| Media placeholders matched against English strings | `<Multimedia omitido>` and every other localisation counted as a text message, skewing word counts | Matches the shape — a whole message in angle brackets — in any language |
| Signature words used a smoothed frequency ratio | Unstable for rare words; the table showed absurdities like ×120 | Log-odds with an informative Dirichlet prior, reported as a z-score |
| A date record was built for every message | A hundred thousand objects carrying six strings each — the reason a large archive crawled on a phone | One record per calendar day, times derived on demand |
| Analysis blocked the main thread with no feedback | A large archive showed a blank screen for seconds | Chunked with a progress overlay; the tab stays responsive |
| A shared reel arrived as its entire caption | Hundreds of words buried the conversation | Collapses to "sent a reel" and an opening fragment, expandable; search still matches inside, and a hit opens the bubble |
| Topics were hardcoded | No way to adapt them without editing source | Editable in the Rhythms panel, saved per browser |

---

## Design notes

Series colours are blue and orange — the first two slots of a palette validated
for colour-vision deficiency on both light and dark surfaces (worst pair ΔE 26.6
light / 27.5 dark against a ≥ 8 target). Brand gold is reserved for interface
chrome and never encodes data. Magnitude uses a single hue, light to dark, with
a legend and the numbers printed in the cells; identity is never carried by
colour alone.

The interface takes its motion cues from [React Bits](https://reactbits.dev) —
a dock-style nav, spotlight cards, count-up figures, a slow aurora field — all
rewritten in plain CSS and vanilla JS so the archive stays dependency-free.
Everything respects `prefers-reduced-motion` and `prefers-color-scheme`.

---

## Supported exports

| Platform | Formats | Notes |
|---|---|---|
| WhatsApp | `.txt`, `.zip` | Android and iOS, 12h/24h, DMY/MDY/YMD, multi-line messages |
| Instagram | `message_*.html`, `.json` | Meta's Latin-1 mojibake repaired |
| Telegram | `messages*.html`, `result.json` | Multipart exports; sender inherited across joined blocks |

Drop in every backup you have. Overlaps are reconciled by content, not filename.

---

## Privacy

There is no backend. The browser build reads files with the File API and never
sends them anywhere; the command-line build never opens a socket. A compiled
archive makes zero network requests — fonts, styles and scripts are all inside
the file.

---

## Requirements

- Browser path: any current browser. `.zip` needs `DecompressionStream`
  (Chrome/Edge 103+, Firefox 113+, Safari 16.4+); unzip manually otherwise.
- CLI path: Python 3.8+, no packages.

## Licence

MIT — see [LICENSE](LICENSE).
