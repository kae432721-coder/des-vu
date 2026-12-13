<div align="center">

# dés vu

**Years of chat exports — WhatsApp, Instagram, Telegram, scattered across a dozen
overlapping backups — merged into one searchable, analysed archive that works
offline forever.**

### [→ Open the app](https://kae432721-coder.github.io/des-vu/)

*No install. No account. Nothing is uploaded — there is no server to upload to.*

</div>

![The chronicle: a session tree with shared reels collapsed to a label](docs/chronicle.png)

---

## Two ways in, one result

**In the browser.** Drop your exports on
[the page](https://kae432721-coder.github.io/des-vu/). Parsing and analysis run
in the tab. Tick which sender is you, and read.

**From a terminal.** `python des_vu.py -i ~/Chat -o archive.html`. Standard
library only, so it runs on Termux with nothing to install.

Both produce the same archive, because they share the same rendering and the
same statistics engine. Either way you end up with **one self-contained HTML
file** — no folder of assets, no network requests, openable in a decade.

---

## Quick start

### Browser

Open [kae432721-coder.github.io/des-vu](https://kae432721-coder.github.io/des-vu/),
drop the files in, press **Open the archive**. **Download standalone archive**
saves the single file.

To run the page locally instead:

```bash
python -m http.server 8080   # then open http://127.0.0.1:8080/
```

### Command line

```bash
git clone https://github.com/kae432721-coder/des-vu.git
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

| Flag | Default | What it does |
|---|---|---|
| `-i, --input` | required | files, globs, folders or `.zip` exports |
| `--me` | guessed | every display name across apps that is you |
| `--my-alias` | `You` | label for your side |
| `--them` | most frequent other | one label for every other sender |
| `--gap` | `6` | hours of silence that start a new conversation |
| `--date-order` | auto | force `DMY` / `MDY` / `YMD` |
| `--no-ig-ampm-swap` | — | read Instagram am/pm verbatim instead of inverting it |
| `-o, --output` | `des_vu_archive.html` | where to write the archive |
| `--json` | — | also dump the raw payload |
| `--list` | — | print senders and file stats, then stop |

---

## What you get

### Chronicle

A virtualised reader over the whole history. Messages from different apps in the
same minute are *not* interleaved: each platform is clustered into collapsible
session blocks laid along one chronological spine. Consecutive messages from one
speaker become a single visual run. Shared reels collapse to **sent a reel** plus
an opening fragment — search still matches inside them and opens the bubble on a
hit.

### Cadence

![Volume over time as a stacked stream, with the table a click away](docs/cadence.png)

Who texted first, measured five ways — first message of the day, and after 3, 6,
12 or 24 hours of silence. Median, mean and 90th-percentile reply latency.
Double-texting runs. The longest silences, with the line that broke each one.
Volume over time is a stacked stream — each band is one speaker, the upper edge
the total — with the full table one click behind it.

### Rhythms

![The shape of a day: a 24-hour radial clock split between both speakers](docs/rhythms.png)

A 7×24 weekday-by-hour heatmap, topic intensity by month, hour or weekday, and a
calendar of every day in the archive. The topic list is editable in place.

**The shape of a day** puts the 24 hours on a dial rather than a row, because a
day is a cycle: each spoke is one hour, split between the two speakers, against
a faint track showing the busiest hour's reach.

### Lexicon

Word and phrase frequency with English and Hinglish stopwords removed, emoji
counts, and *signature words*: the vocabulary each side reaches for more than the
other, scored as a log-odds z-score with an informative Dirichlet prior rather
than a raw ratio — so a word used four times does not outrank a genuine habit.

### Sources

The deduplication ledger: what each file contributed, which duplicates were
dropped, and how every raw sender name was mapped.

Everything is live. Change the session gap, swap the two sides, or edit the topic
list, and all of it recomputes — chunked, behind a progress bar, so the tab never
freezes.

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

Three decisions worth explaining:

**Analytics live in one place, in JavaScript.** The command line parses and
emits; the browser derives every statistic at load time. There is no second
implementation to drift out of step, and the archive can re-derive everything
when you change a parameter.

**Timestamps are wall clocks encoded as UTC.** Chat exports print local time with
no offset. Storing a real epoch would make an archive compiled in Kolkata show
different clock times when opened in Berlin. Every reader uses `getUTC*`
accessors, so the times you saw on your phone are the times you see here.

**The layout measures itself.** The virtual scroller estimates row heights, then
corrects them against what actually rendered, adjusting scroll position so
nothing jumps under you.

### Measured, not assumed

A 120,000-message archive spanning 3,565 days, opened at phone width with the CPU
throttled 4× to stand in for a mid-range handset:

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

## Supported exports

| Platform | Formats | Notes |
|---|---|---|
| WhatsApp | `.txt`, `.zip` | Android and iOS, 12h/24h, DMY/MDY/YMD, multi-line messages |
| Instagram | `message_*.html`, `.json` | Meta's Latin-1 mojibake repaired, including emoji |
| Telegram | `messages*.html`, `result.json` | Multipart exports; sender inherited across joined blocks |

Drop in every backup you have. Overlaps are reconciled by content, not filename.

---

## Tests

```bash
npm install && npx playwright install chromium
npm test
```

`tests/parity.mjs` is the one that matters. The three formats are parsed twice —
Python for the command line, JavaScript for the browser — and that duplication is
the weakest seam in the project. The test runs both over identical fixtures and
fails if one message differs in timestamp, side, platform, flags, sender or text.
**It found two real bugs the first time it ran.**

`tests/smoke.mjs` compiles an archive, opens it in Chromium, and checks that it
boots, virtualises, searches, recomputes, collapses a shared caption, scrolls to
the end, renders in both themes and at phone width, and logs nothing to the
console. See [tests/README.md](tests/README.md).

---

## Privacy

There is no backend. The browser build reads files with the File API and never
sends them anywhere; the command-line build never opens a socket. A compiled
archive makes zero network requests — fonts, styles and scripts are all inside
the file.

## Requirements

- **Browser:** any current one. `.zip` needs `DecompressionStream`
  (Chrome/Edge 103+, Firefox 113+, Safari 16.4+); unzip manually otherwise.
- **CLI:** Python 3.8+, no packages.

---

## Known limitations

Worth saying plainly:

- **The chronicle is not readable by a screen reader.** Only about thirty rows
  exist in the DOM at a time; the rest is unreachable. Fixing it properly needs a
  separate non-virtualised view.
- **The fixtures are synthetic.** The parity test proves the two parsers agree,
  not that either is right about every real export. If one of yours parses badly,
  add a trimmed copy to `tests/make_fixtures.py` and the test will hold that line
  from then on.
- **Edited messages, polls and quoted replies** are read as ordinary text.
- **The topic list lives in `localStorage`**, so it does not travel with a shared
  archive.

---

## Design notes

Series colours are blue and orange — the first two slots of a palette validated
for colour-vision deficiency on both light and dark surfaces (worst pair ΔE 26.6
light, 27.5 dark, against a ≥ 8 target). Brand gold is reserved for interface
chrome and never encodes data. Magnitude uses a single hue, light to dark, with a
legend and the numbers printed in the cells; identity is never carried by colour
alone.

Motion cues come from [React Bits](https://reactbits.dev) — a dock-style nav,
spotlight cards, count-up figures, a slow aurora field — rewritten in plain CSS
and vanilla JS so the archive stays dependency-free. Everything respects
`prefers-reduced-motion` and `prefers-color-scheme`.

---

## Changelog

<details>
<summary><b>3.1</b> — tests, collapsed reel captions, six fixes</summary>

| Problem | Effect | Fix |
|---|---|---|
| Mojibake repair tested only 2- and 3-byte UTF-8 lead bytes | Every emoji in an Instagram JSON export stayed broken, and emoji counts were wrong | Lead-byte class widened to `U+00C2–U+00F4` |
| Instagram nests the author inside the message body | The browser parser glued the sender's name to the front of every Instagram message; Python did not, so the two disagreed | Author and timestamp subtrees removed before reading the body — caught by the new parity test |
| Reply latency was capped by the session gap | Changing a control labelled "6h gap" silently moved median reply speed | Replies have their own window |
| Media placeholders matched English strings | `<Multimedia omitido>` and every other localisation counted as text, skewing word counts | Matches the shape — a whole message in angle brackets — in any language |
| Signature words used a smoothed frequency ratio | Unstable for rare words; the table showed absurdities like ×120 | Log-odds with an informative Dirichlet prior, as a z-score |
| A date record per message | A hundred thousand objects holding six strings each | One record per calendar day, times derived on demand |
| Analysis blocked the main thread silently | A large archive showed a blank screen for seconds | Chunked behind a progress overlay |
| A shared reel arrived as its entire caption | Hundreds of words buried the conversation | Collapses to "sent a reel" plus an opening fragment |
| Topics were hardcoded | No way to adapt them without editing source | Editable in the Rhythms panel |

</details>

<details>
<summary><b>3.0</b> — rebuilt compiler, shared analytics, browser intake</summary>

| Problem | Effect | Fix |
|---|---|---|
| Dedup key omitted sender and platform | Two people saying "ok" in the same minute collapsed into one; the second was silently dropped | Key is now `platform \| minute \| sender \| text \| seq` |
| Backslashes inside f-string expressions | `SyntaxError` on Python 3.11 and earlier — the file would not parse | Patterns hoisted to module constants |
| `parse_multiplatform_file` defined three times | The last definition won and had no JSON branch, so `result.json` and Instagram JSON were read as empty | One parser per format, dispatched by content sniffing |
| Dated lines with no `Sender:` | Encryption notices and subject changes were appended to the previous message body | Recognised and skipped |
| Date order decided by the first ambiguous date | `05/04` could silently become the wrong month for a whole file | Voted across every date in the file |
| Final message burst never closed | The last double-texting run was never counted | Burst closed after the loop |
| Long silences only recorded above the session gap | Setting `--gap 36` hid every silence | Silences computed independently |
| Search highlighted the escaped HTML | Queries containing `&` or `<` never matched | Highlighting runs on the raw string |
| `\b` word boundaries on Devanagari | Hindi keywords never matched a topic | Unicode-aware boundaries |
| Emoji matched by a hand-rolled range | ZWJ sequences and skin tones were split | `\p{Extended_Pictographic}` with sequence grouping |
| Nested markup inside a message body | Non-greedy regex stopped at the first `</div>` | Depth-tracking block parser / `DOMParser` |
| Google Fonts `@import` in an "offline" file | The archive phoned home | System font stacks only |

</details>

---

## Licence

MIT — see [LICENSE](LICENSE).
