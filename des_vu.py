#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
dés vu — multi-platform chat archive compiler.

Reads WhatsApp (.txt), Instagram and Telegram (.html / .json) exports — including
zipped ones and a dozen overlapping backups of the same conversation — merges and
deduplicates them, and writes one self-contained HTML archive that works offline.

The statistics are not computed here. They live in assets/analyze.js and run in
the browser, so the command line and the drag-and-drop page cannot drift apart,
and so the archive can re-derive everything live when you change the session gap
or swap the two sides.

Standard library only. Python 3.8+.

    python des_vu.py -i ~/Chat --list
    python des_vu.py -i ~/Chat --me "My Name" "my_handle" -o archive.html
"""

import argparse
import calendar
import json
import os
import re
import sys
import zipfile
from datetime import datetime
from html.parser import HTMLParser

VERSION = "3.1.2"

P_WP, P_IG, P_TG = 0, 1, 2
F_MEDIA, F_DELETED, F_SHARE = 1, 2, 4

# A shared reel or post arrives as its whole caption, which can run to hundreds
# of words. Flag it here; the renderer collapses it to "sent a reel" plus an
# opening fragment.
RE_SHARE = re.compile(
    r"(?:instagram\.com|instagr\.am)/(?:reel|reels|p|tv)/"
    r"|(?:youtube\.com/shorts|tiktok\.com/@)", re.I)

# WhatsApp localises every placeholder: <Media omitted>, <Multimedia omitido>,
# <Medien ausgeschlossen>. Matching the *shape* catches all of them in any
# language, which a list of English strings never could.
RE_MEDIA_SHAPE = re.compile(r"^<[^<>]{1,70}>$")


def share_flag(text):
    return F_SHARE if RE_SHARE.search(text or "") else 0

ASSET_DIRS = ("assets", ".", "../assets")
TEXT_EXTS = (".txt", ".html", ".htm", ".json")
SKIP_NAMES = re.compile(r"^(des_vu|archive|des-vu|unified|tree|merger|index|wall)", re.I)


# =============================================================================
# text normalisation
# =============================================================================

_INVISIBLE = dict.fromkeys(
    [0x200E, 0x200F, 0x200B, 0x202A, 0x202B, 0x202C, 0x2066, 0x2067, 0x2068, 0x2069, 0xFEFF],
    None,
)


def clean(value):
    """Strip bidi/zero-width marks and fold exotic spaces to a plain space."""
    if not value:
        return ""
    text = str(value).replace(" ", " ").replace(" ", " ")
    return text.translate(_INVISIBLE)


def collapse(value):
    return re.sub(r"\s+", " ", value).strip()


_MOJI = re.compile("[Â-ô][\u0080-¿]")


def fix_meta(value):
    """Meta writes UTF-8 bytes re-read as Latin-1. Repair only when the string
    actually carries that signature, so clean text is never mangled."""
    if not value or not _MOJI.search(value):
        return value
    try:
        return value.encode("latin-1").decode("utf-8")
    except (UnicodeEncodeError, UnicodeDecodeError):
        return value


def norm_name(value):
    return collapse(clean(str(value or "")).lstrip("~ ")).lower()


# =============================================================================
# timestamps
#
# Every timestamp is stored as the wall clock printed in the export, encoded as
# a UTC epoch. Readers decode with UTC accessors, so an archive compiled in
# Kolkata shows the same clock times when opened anywhere else.
# =============================================================================

MONTHS = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "sept": 9, "oct": 10, "nov": 11, "dec": 12,
}


def make_ts(year, month, day, hour, minute, second=0):
    if year < 100:
        year += 2000 if year < 70 else 1900
    try:
        dt = datetime(year, month, day, hour, minute, second)
    except ValueError:
        return None
    return calendar.timegm(dt.timetuple())


def wall_clock(epoch):
    """A true UTC instant (JSON exports) -> the wall-clock encoding used above."""
    try:
        dt = datetime.fromtimestamp(float(epoch))
    except (ValueError, OverflowError, OSError):
        return None
    return calendar.timegm(dt.timetuple())


# Instagram's own exports print the am/pm marker inverted in some downloads,
# so an evening message arrives labelled morning. dés vu flips it back for
# Instagram only — WhatsApp and Telegram timestamps are read verbatim.
# --no-ig-ampm-swap turns this off if a future export is printed correctly.
IG_SWAP_AMPM = True


def flip_ampm(ampm):
    if not ampm:
        return ampm
    return ("p" if ampm[0].lower() == "a" else "a") + ampm[1:]


def hour24(hour, ampm):
    if not ampm:
        return hour
    first = ampm[0].lower()
    if first == "p" and hour < 12:
        return hour + 12
    if first == "a" and hour == 12:
        return 0
    return hour


def detect_order(samples, forced=None):
    """Vote across every date in the file instead of trusting the first
    ambiguous one, which is how 05/04 silently became the wrong month."""
    if forced:
        return forced
    dmy = mdy = ymd = 0
    for sample in samples:
        parts = re.split(r"[/.\-]", sample.strip())
        if len(parts) != 3:
            continue
        try:
            first, second = int(parts[0]), int(parts[1])
        except ValueError:
            continue
        if len(parts[0]) == 4 or first > 31:
            ymd += 1
        elif first > 12:
            dmy += 1
        elif second > 12:
            mdy += 1
    if ymd > dmy and ymd > mdy:
        return "YMD"
    if dmy >= mdy and dmy > 0:
        return "DMY"
    if mdy > 0:
        return "MDY"
    return "DMY"


def numeric_date(value, order):
    parts = re.split(r"[/.\-]", value.strip())
    if len(parts) != 3:
        return None
    try:
        a, b, c = int(parts[0]), int(parts[1]), int(parts[2])
    except ValueError:
        return None
    if len(parts[0]) == 4 or order == "YMD":
        return a, b, c
    if order == "MDY":
        return c, a, b
    return c, b, a


_AMPM = re.compile(r"([ap])\s*m\b")


def clock_parts(value):
    text = value.lower().replace(".", "").strip()
    found = _AMPM.search(text)
    text = _AMPM.sub("", text).strip()
    bits = text.split(":")
    try:
        hour = int(bits[0])
    except (ValueError, IndexError):
        return None
    minute = int(bits[1]) if len(bits) > 1 and bits[1].isdigit() else 0
    second = int(bits[2]) if len(bits) > 2 and bits[2].isdigit() else 0
    return hour24(hour, found.group(1) if found else None), minute, second


RE_ISO = re.compile(r"(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?")
RE_TG = re.compile(r"(\d{1,2})\.(\d{1,2})\.(\d{4})[ ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?")
RE_MDY = re.compile(
    r"([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap])\.?m\.?",
    re.I,
)
RE_DMY = re.compile(
    r"(\d{1,2})\s+([A-Za-z]{3,9}),?\s+(\d{4})[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(?:([ap])\.?m\.?)?",
    re.I,
)
RE_TZ_SUFFIX = re.compile(r"\s+UTC[+-]\d{1,2}:?\d{2}\s*$", re.I)


def parse_text_date(raw, swap_ampm=False):
    """Timestamps as printed by Instagram and Telegram HTML exports.

    swap_ampm inverts the am/pm marker before the 12-hour conversion; only
    the Instagram reader passes it, and only the two 12-hour branches below
    carry a marker at all, so ISO and Telegram timestamps are never touched.
    """
    text = RE_TZ_SUFFIX.sub("", clean(raw).strip())

    found = RE_ISO.search(text)
    if found:
        g = found.groups()
        return make_ts(int(g[0]), int(g[1]), int(g[2]), int(g[3]), int(g[4]), int(g[5] or 0))

    found = RE_TG.search(text)
    if found:
        g = found.groups()
        return make_ts(int(g[2]), int(g[1]), int(g[0]), int(g[3]), int(g[4]), int(g[5] or 0))

    found = RE_MDY.search(text)
    if found:
        g = found.groups()
        month = MONTHS.get(g[0][:4].lower()) or MONTHS.get(g[0][:3].lower())
        if month:
            marker = flip_ampm(g[6]) if swap_ampm else g[6]
            return make_ts(int(g[2]), month, int(g[1]), hour24(int(g[3]), marker), int(g[4]), int(g[5] or 0))

    found = RE_DMY.search(text)
    if found:
        g = found.groups()
        month = MONTHS.get(g[1][:4].lower()) or MONTHS.get(g[1][:3].lower())
        if month:
            marker = flip_ampm(g[6]) if swap_ampm else g[6]
            return make_ts(int(g[2]), month, int(g[0]), hour24(int(g[3]), marker), int(g[4]), int(g[5] or 0))

    return None


# =============================================================================
# WhatsApp
# =============================================================================

RE_WA = re.compile(
    r"^\[?\s*(\d{1,4}[/.\-]\d{1,2}[/.\-]\d{1,4})"
    r",?\s+(\d{1,2}:\d{2}(?::\d{2})?\s*(?:[apAP]\.?[mM]\.?)?)"
    r"\s*\]?\s*(?:[-–—]\s*)?(.*)$"
)
RE_WA_SENDER = re.compile(r"^([^:]{1,80}):\s?(.*)$", re.S)

WA_SYSTEM = (
    "messages and calls are end-to-end encrypted",
    "messages to this chat and calls are now secured",
    "your security code with",
    "changed their phone number",
    "changed the subject",
    "changed this group's icon",
    "created group",
    "created this group",
    "added you",
    "joined using this group's invite link",
    "disappearing messages",
    "you blocked this contact",
    "missed voice call",
    "missed video call",
    "waiting for this message",
)

WA_MEDIA = (
    "<media omitted>", "<medios omitidos>", "image omitted", "video omitted",
    "audio omitted", "sticker omitted", "gif omitted", "document omitted",
    "contact card omitted", "(file attached)",
)

WA_DELETED = ("this message was deleted", "you deleted this message", "message deleted")


def has_any(lower, markers):
    return any(marker in lower for marker in markers)


def parse_whatsapp(text, date_order=None):
    raw, samples, current, skipped = [], [], None, 0

    for line in text.splitlines():
        line = clean(line.rstrip("\r\n"))
        found = RE_WA.match(line)
        if not found:
            if current is not None:
                current["body"] += "\n" + line
            continue

        rest = found.group(3)
        head = RE_WA_SENDER.match(rest)
        if not head:
            # A dated line without "Sender:" is always a WhatsApp notice, never
            # a message. The old parser glued these onto the previous bubble.
            skipped += 1
            continue

        sender = head.group(1).strip().lstrip("~ ").strip()
        if not sender or (len(rest) < 160 and has_any(rest.lower(), WA_SYSTEM)):
            skipped += 1
            continue

        if current is not None:
            raw.append(current)
        if len(samples) < 400:
            samples.append(found.group(1))
        current = {
            "date": found.group(1),
            "time": found.group(2),
            "sender": sender,
            "body": head.group(2),
        }

    if current is not None:
        raw.append(current)

    order = detect_order(samples, date_order)
    out, undated = [], 0

    for item in raw:
        parts = numeric_date(item["date"], order)
        clock = clock_parts(item["time"])
        if not parts or not clock:
            undated += 1
            continue
        year, month, day = parts
        ts = make_ts(year, month, day, *clock)
        if ts is None:
            ts = make_ts(year, day, month, *clock)   # day/month confusion fallback
        if ts is None:
            undated += 1
            continue

        body = item["body"].strip()
        lower = body.lower()
        flags = share_flag(body)
        if RE_MEDIA_SHAPE.match(body) or has_any(lower, WA_MEDIA) or lower == "null":
            flags |= F_MEDIA
        if len(body) < 60 and has_any(lower, WA_DELETED):
            flags |= F_DELETED
        out.append((ts, item["sender"], body, P_WP, flags))

    return {"messages": out, "order": order, "skipped": skipped, "undated": undated}


# =============================================================================
# HTML (Instagram + Telegram)
# =============================================================================

class BlockParser(HTMLParser):
    """Streaming block reader.

    A *block* opens on a tag whose classes match ``block_cls`` and closes when
    the document returns to that depth. Inside it, *sections* open the same way
    and collect their own text, so nested markup inside a message body no longer
    truncates it at the first closing tag (the regex version stopped there).
    """

    def __init__(self, block_cls, sections, skip_cls=(), attr_sections=()):
        super().__init__(convert_charrefs=True)
        self.block_cls = block_cls
        self.sections = sections          # {name: (class, ...)}
        self.skip_cls = skip_cls
        self.attr_sections = dict(attr_sections)   # {name: attribute}
        self.records = []
        self.depth = 0
        self.block_depth = None
        self.current = None
        self.stack = []                   # [(name, depth)]
        self.skip = False

    @staticmethod
    def _classes(attrs):
        for key, value in attrs:
            if key == "class":
                return (value or "").split()
        return []

    @staticmethod
    def _attr(attrs, want):
        for key, value in attrs:
            if key == want:
                return value
        return None

    def handle_starttag(self, tag, attrs):
        if tag in ("br", "img", "hr", "input", "meta", "link", "source"):
            if tag == "br" and self.stack:
                self.current[self.stack[-1][0]].append("\n")
            if tag in ("img", "source") and self.current is not None:
                self.current["_media"] = True
            return

        self.depth += 1
        classes = self._classes(attrs)

        if self.block_depth is None:
            if any(c in classes for c in self.block_cls):
                self.block_depth = self.depth
                self.skip = any(c in classes for c in self.skip_cls)
                self.current = {name: [] for name in self.sections}
                self.current["_media"] = False
                for name, attribute in self.attr_sections.items():
                    self.current.setdefault(name, [])
            return

        if any(c in classes for c in self.skip_cls):
            self.skip = True

        for name, wanted in self.sections.items():
            if self.stack and self.stack[-1][0] == name:
                continue
            if any(c in classes for c in wanted):
                attribute = self.attr_sections.get(name)
                if attribute:
                    value = self._attr(attrs, attribute)
                    if value:
                        self.current[name] = [value]
                        break
                self.stack.append((name, self.depth))
                break

    def handle_endtag(self, tag):
        if tag in ("br", "img", "hr", "input", "meta", "link", "source"):
            return
        while self.stack and self.stack[-1][1] >= self.depth:
            self.stack.pop()
        if self.block_depth is not None and self.depth <= self.block_depth:
            if not self.skip and self.current is not None:
                self.records.append(self.current)
            self.block_depth = None
            self.current = None
            self.stack = []
            self.skip = False
        self.depth = max(0, self.depth - 1)

    def handle_data(self, data):
        if self.stack and self.current is not None:
            self.current[self.stack[-1][0]].append(data)

    @staticmethod
    def text(record, name):
        joined = "".join(record.get(name) or [])
        joined = clean(joined)
        joined = re.sub(r"[ \t]+\n", "\n", joined)
        return joined.strip()


def parse_instagram_html(source):
    parser = BlockParser(
        block_cls=("_a6-g", "pam"),
        sections={"who": ("_a6-h", "_2pim"), "body": ("_a6-p", "_2let"), "when": ("_a6-o", "_2lem")},
    )
    parser.feed(source)
    out = []
    for record in parser.records:
        when = BlockParser.text(record, "when")
        ts = parse_text_date(when, IG_SWAP_AMPM)
        if ts is None:
            continue
        sender = fix_meta(BlockParser.text(record, "who"))
        body = fix_meta(BlockParser.text(record, "body"))
        if not sender:
            continue
        flags = share_flag(body)
        if not body or record.get("_media"):
            flags |= F_MEDIA
            body = body or "<media omitted>"
        out.append((ts, sender, body, P_IG, flags))
    return {"messages": out}


def parse_telegram_html(source):
    parser = BlockParser(
        block_cls=("message",),
        sections={"who": ("from_name",), "body": ("text",), "when": ("date",)},
        skip_cls=("service",),
        attr_sections={"when": "title"},
    )
    parser.feed(source)
    out, last = [], ""
    for record in parser.records:
        who = BlockParser.text(record, "who")
        who = re.sub(r"\s*via\s+@\S+$", "", who)
        if who:
            last = who
        ts = parse_text_date(BlockParser.text(record, "when"))
        if ts is None or not last:
            continue
        body = BlockParser.text(record, "body")
        flags = share_flag(body)
        if record.get("_media") and not body:
            flags |= F_MEDIA
            body = "<media omitted>"
        if not body:
            continue
        out.append((ts, last, body, P_TG, flags))
    return {"messages": out}


def parse_html(source):
    # Telegram Desktop and Instagram both ship .html; sniff the markup rather
    # than trust a filename the user is free to change.
    if "from_name" in source or "message default" in source:
        return parse_telegram_html(source)
    result = parse_instagram_html(source)
    if result["messages"]:
        return result
    return parse_telegram_html(source)


# =============================================================================
# JSON (Instagram / Messenger / Telegram)
# =============================================================================

def telegram_text(value):
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        chunks = []
        for part in value:
            if isinstance(part, str):
                chunks.append(part)
            elif isinstance(part, dict):
                chunks.append(part.get("text", ""))
        return "".join(chunks)
    return ""


def parse_json(source):
    try:
        data = json.loads(source)
    except ValueError as exc:
        return {"messages": [], "error": "invalid JSON ({})".format(exc.args[0][:60])}

    if isinstance(data, list):
        items = data
    elif isinstance(data, dict) and isinstance(data.get("messages"), list):
        items = data["messages"]
    else:
        return {"messages": [], "error": "no messages array"}

    out = []
    for item in items:
        if not isinstance(item, dict):
            continue
        flags = 0

        if isinstance(item.get("timestamp_ms"), (int, float)):          # Instagram
            ts = wall_clock(item["timestamp_ms"] / 1000.0)
            sender = fix_meta(item.get("sender_name") or "Unknown")
            body = fix_meta(item.get("content") or "")
            platform = P_IG
            share = item.get("share")
            if isinstance(share, dict):
                flags |= F_SHARE
                if not body and share.get("share_text"):
                    body = fix_meta(share["share_text"])
                if share.get("link"):
                    body = (body + "\n" if body else "") + share["link"]
            if any(item.get(k) for k in ("photos", "videos", "audio_files", "sticker")):
                flags |= F_MEDIA
                body = body or "<media omitted>"
        elif item.get("type") == "message" or "from" in item:           # Telegram
            platform = P_TG
            if item.get("date_unixtime") is not None:
                ts = wall_clock(int(item["date_unixtime"]))
            else:
                ts = parse_text_date(item.get("date") or "")
            sender = item.get("from") or item.get("actor") or "Unknown"
            body = telegram_text(item.get("text"))
            if any(item.get(k) for k in ("photo", "file", "media_type", "sticker_emoji")):
                flags |= F_MEDIA
                body = body or "<media omitted>"
        else:
            continue

        if ts is None or not sender:
            continue
        body = (body or "").strip()
        if not body:
            continue
        flags |= share_flag(body)
        out.append((ts, str(sender), body, platform, flags))

    return {"messages": out}


# =============================================================================
# ingestion
# =============================================================================

def parse_source(name, source, date_order=None):
    ext = os.path.splitext(name)[1].lower()
    if ext == ".txt":
        return parse_whatsapp(source, date_order)
    if ext in (".html", ".htm"):
        return parse_html(source)
    if ext == ".json":
        return parse_json(source)
    stripped = source.lstrip()[:1]
    if stripped in ("[", "{"):
        return parse_json(source)
    if "<div" in source[:4000] or "<html" in source[:4000].lower():
        return parse_html(source)
    return parse_whatsapp(source, date_order)


def read_sources(paths):
    """Yield (display name, text) for every readable export, unpacking zips."""
    for path in paths:
        name = os.path.basename(path)
        if name.lower().endswith(".zip"):
            try:
                with zipfile.ZipFile(path) as archive:
                    for info in archive.infolist():
                        inner = os.path.basename(info.filename)
                        if info.is_dir() or not inner or inner.startswith("."):
                            continue
                        if not inner.lower().endswith(TEXT_EXTS) or SKIP_NAMES.match(inner):
                            continue
                        with archive.open(info) as handle:
                            yield inner, handle.read().decode("utf-8", "replace")
            except (zipfile.BadZipFile, OSError) as exc:
                print("  [!] {}: {}".format(name, exc), file=sys.stderr)
            continue
        try:
            with open(path, "r", encoding="utf-8", errors="replace") as handle:
                yield name, handle.read()
        except OSError as exc:
            print("  [!] {}: {}".format(name, exc), file=sys.stderr)


def ingest(paths, me=None, my_alias="You", them=None, gap_hours=6.0, date_order=None):
    seen = set()
    merged, bundles = [], []
    counts = {}

    for name, source in read_sources(paths):
        try:
            result = parse_source(name, source, date_order)
        except Exception as exc:                      # a malformed export must not stop the run
            bundles.append({"file": name, "parsed": 0, "added": 0, "dups": 0, "error": str(exc)[:120]})
            continue

        messages = result.get("messages", [])
        per_minute = {}
        added = dups = 0

        for ts, sender, body, platform, flags in messages:
            # Platform and sender belong in the key. Without them, two people
            # saying "ok" in the same minute collided and the second message was
            # dropped as a duplicate export.
            bucket = (platform, ts - (ts % 60), norm_name(sender), collapse(body.lower()))
            sequence = per_minute.get(bucket, 0) + 1
            per_minute[bucket] = sequence
            key = bucket + (sequence,)
            if key in seen:
                dups += 1
                continue
            seen.add(key)
            merged.append((ts, sender, body, platform, flags))
            counts[sender] = counts.get(sender, 0) + 1
            added += 1

        bundles.append({
            "file": name,
            "parsed": len(messages),
            "added": added,
            "dups": dups,
            "order": result.get("order"),
            "skipped": result.get("skipped", 0),
            "error": result.get("error"),
        })

    merged.sort(key=lambda row: row[0])

    senders = sorted(counts.items(), key=lambda kv: -kv[1])
    mine = {norm_name(n) for n in (me or []) if norm_name(n)}
    if not mine:
        for sender, _ in senders:
            if norm_name(sender) in ("you", "me", "myself"):
                mine.add(norm_name(sender))
    if not mine and len(senders) >= 2:
        mine.add(norm_name(senders[-1][0]))

    others = [s for s, _ in senders if norm_name(s) not in mine]
    them_name = them or (others[0] if others else "Them")
    me_name = my_alias or "You"

    names, index = [], {}

    def name_index(label):
        if label not in index:
            index[label] = len(names)
            names.append(label)
        return index[label]

    rows = []
    for ts, sender, body, platform, flags in merged:
        is_me = norm_name(sender) in mine
        label = me_name if is_me else (them_name if them else sender)
        rows.append([ts, 1 if is_me else 0, name_index(label), platform, flags, body])

    return {
        "v": 3,
        "meta": {
            "name": "dés vu",
            "version": VERSION,
            "generated": datetime.now().isoformat(timespec="seconds"),
            "source": "cli",
        },
        "names": names,
        "participants": {
            "me": me_name,
            "them": them_name,
            "myRaw": sorted(mine),
            "senderCounts": dict(senders),
        },
        "bundles": bundles,
        "config": {"gapHours": gap_hours},
        "msgs": rows,
    }


# =============================================================================
# compilation
# =============================================================================

def asset_path(filename):
    here = os.path.dirname(os.path.abspath(__file__))
    for folder in ASSET_DIRS:
        candidate = os.path.join(here, folder, filename)
        if os.path.exists(candidate):
            return candidate
    raise SystemExit(
        "[!] Missing asset: {}\n"
        "    des_vu.py needs the assets/ folder beside it. Clone or download the\n"
        "    whole repository rather than this file alone.".format(filename)
    )


def read_asset(filename):
    with open(asset_path(filename), "r", encoding="utf-8") as handle:
        return handle.read()


def compile_archive(payload, output):
    template = read_asset("archive.tpl.html")
    blob = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
    title = "{} & {}".format(payload["participants"]["them"], payload["participants"]["me"])
    title = re.sub(r"[<>&]", "", title)

    # str.replace with a plain string is used deliberately: re.sub would treat
    # backslashes and group references inside the asset text as escapes.
    html = template
    for marker, value in (
        ("/*__CSS__*/", read_asset("desvu.css")),
        ("/*__ANALYZE__*/", read_asset("analyze.js")),
        ("/*__UI__*/", read_asset("ui.js")),
        ("/*__PAYLOAD__*/", blob),
        ("__TITLE__", title),
    ):
        html = html.replace(marker, value)

    with open(output, "w", encoding="utf-8") as handle:
        handle.write(html)
    return output


def discover(inputs):
    import glob

    found = []
    for item in inputs:
        if os.path.isdir(item):
            for root, _, files in os.walk(item):
                for name in sorted(files):
                    if name.lower().endswith(TEXT_EXTS + (".zip",)) and not SKIP_NAMES.match(name):
                        found.append(os.path.join(root, name))
        else:
            matches = sorted(glob.glob(item))
            found.extend(matches if matches else ([item] if os.path.exists(item) else []))

    unique, seen = [], set()
    for path in found:
        real = os.path.abspath(path)
        if real not in seen:
            seen.add(real)
            unique.append(path)
    return unique


def print_senders(payload):
    counts = payload["participants"]["senderCounts"]
    if not counts:
        print("  (no senders found — check that these are real chat exports)")
        return
    width = max(len(s) for s in counts) + 2
    print("\n  Sender names found — pass yours to --me:")
    for sender, count in counts.items():
        side = "you" if norm_name(sender) in payload["participants"]["myRaw"] else "them"
        print("    {}  {:>9,}   -> {}".format(sender.ljust(width), count, side))
    print()


# =============================================================================
# cli
# =============================================================================

def main(argv=None):
    parser = argparse.ArgumentParser(
        prog="des_vu.py",
        description="Compile chat exports into one self-contained HTML archive.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="examples:\n"
               "  python des_vu.py -i ~/Chat --list\n"
               "  python des_vu.py -i ~/Chat --me \"My Name\" \"my_handle\" -o archive.html\n",
    )
    parser.add_argument("-i", "--input", nargs="+", required=True,
                        help="files, globs, folders or .zip exports")
    parser.add_argument("--me", nargs="+", default=[],
                        help="every display name across apps that belongs to you")
    parser.add_argument("--my-alias", default="You", help="how your side is labelled")
    parser.add_argument("--them", default=None, help="one label for every other sender")
    parser.add_argument("--gap", type=float, default=6.0,
                        help="hours of silence that start a new conversation (default 6)")
    parser.add_argument("--date-order", choices=["DMY", "MDY", "YMD"], default=None,
                        help="override day/month detection")
    parser.add_argument("-o", "--output", default="des_vu_archive.html", help="output HTML path")
    parser.add_argument("--json", dest="json_out", default=None,
                        help="also write the raw payload to this path")
    parser.add_argument("--list", action="store_true",
                        help="list sender names and file stats, then stop")
    parser.add_argument("--quiet", action="store_true", help="only print the output path")
    parser.add_argument("--no-ig-ampm-swap", dest="ig_ampm_swap", action="store_false",
                        help="read Instagram am/pm markers verbatim instead of inverting them")
    args = parser.parse_args(argv)

    global IG_SWAP_AMPM
    IG_SWAP_AMPM = args.ig_ampm_swap

    files = discover(args.input)
    if not files:
        print("[!] No chat files found in: {}".format(", ".join(args.input)), file=sys.stderr)
        return 1

    if not args.quiet:
        print("dés vu {} — compiling {} file(s)".format(VERSION, len(files)))

    payload = ingest(
        files,
        me=args.me,
        my_alias=args.my_alias,
        them=args.them,
        gap_hours=args.gap,
        date_order=args.date_order,
    )

    if not args.quiet:
        for bundle in payload["bundles"]:
            note = ""
            if bundle.get("error"):
                note = "  [!] " + str(bundle["error"])
            elif bundle.get("skipped"):
                note = "  ({} notices skipped)".format(bundle["skipped"])
            print("  {:<42} {:>7,} parsed  {:>7,} kept  {:>6,} dupes{}".format(
                bundle["file"][:42], bundle["parsed"], bundle["added"], bundle["dups"], note))

    total = len(payload["msgs"])
    if not total:
        print("[!] Parsed 0 messages. Run with --list to see what was read.", file=sys.stderr)
        print_senders(payload)
        return 1

    if args.list:
        print_senders(payload)
        print("  {:,} unique messages ready to compile.".format(total))
        return 0

    if not args.me and not args.quiet:
        print("\n  [!] No --me given, so the sides were guessed.")
        print_senders(payload)

    out = compile_archive(payload, args.output)
    if args.json_out:
        with open(args.json_out, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, ensure_ascii=False, separators=(",", ":"))

    size = os.path.getsize(out) / 1024.0
    if args.quiet:
        print(out)
    else:
        print("\n  {:,} unique messages  ·  left: {}  ·  right: {}".format(
            total, payload["participants"]["them"], payload["participants"]["me"]))
        print("  written to {} ({:,.0f} KB)".format(out, size))
    return 0


if __name__ == "__main__":
    sys.exit(main())
