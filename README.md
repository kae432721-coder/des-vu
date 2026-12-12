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
for far more than the other.

**Sources** — the deduplication ledger: what each file contributed, which
duplicates were dropped, and how every raw sender name was mapped.

Everything is live. Change the session gap or swap the two sides from the top
bar and all of it recomputes.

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
