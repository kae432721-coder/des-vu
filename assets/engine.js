/* ==========================================================================
   dés vu — ingestion engine (browser)
   Parses WhatsApp / Instagram / Telegram exports entirely client-side and
   emits the same compact payload the Python CLI produces.

   Timestamps are stored as the *wall clock of the export*, encoded as a UTC
   epoch. Every consumer reads them back with getUTC* accessors, so an archive
   compiled in Kolkata shows identical times when opened in Berlin.
   ========================================================================== */
(function (root) {
  "use strict";

  var PLATFORMS = ["wp", "ig", "tg"];
  var P_WP = 0, P_IG = 1, P_TG = 2;
  var F_MEDIA = 1, F_DELETED = 2, F_SHARE = 4;

  /* A shared reel or post arrives as its whole caption, which can run to
     hundreds of words and swamps the reading column. Flag it here; the
     renderer collapses it to "sent a reel" plus an opening fragment. */
  var RE_SHARE = /(?:instagram\.com|instagr\.am)\/(?:reel|reels|p|tv)\/|(?:youtube\.com\/shorts|tiktok\.com\/@)/i;

  function shareFlag(text) { return RE_SHARE.test(text || "") ? F_SHARE : 0; }

  /* WhatsApp localises every placeholder: <Media omitted>, <Multimedia
     omitido>, <Medien ausgeschlossen>. Matching the *shape* — a whole message
     wrapped in angle brackets — catches all of them, in any language, which a
     list of English strings never could. */
  var RE_MEDIA_SHAPE = /^<[^<>]{1,70}>$/;

  /* ---------------------------------------------------------------- text -- */

  var INVISIBLE = /[‎‏​‪‫‬⁦⁧⁨⁩﻿]/g;

  function clean(s) {
    if (!s) return "";
    return String(s)
      .replace(/ | /g, " ")
      .replace(INVISIBLE, "");
  }

  function collapse(s) {
    return s.replace(/\s+/g, " ").trim();
  }

  /* Meta exports UTF-8 bytes re-read as Latin-1. Repair only when the string
     actually carries the mojibake signature, so clean text is never mangled. */
  var MOJI = /[Â-ô][\u0080-¿]/;
  function fixMeta(s) {
    if (!s || !MOJI.test(s)) return s;
    try {
      var n = s.length, bytes = new Uint8Array(n);
      for (var i = 0; i < n; i++) {
        var c = s.charCodeAt(i);
        if (c > 0xff) return s;
        bytes[i] = c;
      }
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (e) {
      return s;
    }
  }

  /* --------------------------------------------------------------- dates -- */

  var MONTHS = {
    jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
    jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
    sept: 9
  };

  function mkTs(y, mo, d, h, mi, s) {
    if (y < 100) y += y < 70 ? 2000 : 1900;
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
    var t = Date.UTC(y, mo - 1, d, h, mi, s || 0);
    if (!isFinite(t)) return null;
    // reject rolled-over dates (31 Feb -> 3 Mar)
    var dt = new Date(t);
    if (dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
    return Math.floor(t / 1000);
  }

  function hour24(h, ampm) {
    if (!ampm) return h;
    ampm = ampm.toLowerCase();
    if (ampm[0] === "p" && h < 12) return h + 12;
    if (ampm[0] === "a" && h === 12) return 0;
    return h;
  }

  /* Decide DD/MM vs MM/DD vs YYYY/MM/DD by voting over every date in the file,
     rather than trusting the first ambiguous one. */
  function detectOrder(samples, forced) {
    if (forced) return forced;
    var dmy = 0, mdy = 0, ymd = 0;
    for (var i = 0; i < samples.length; i++) {
      var p = samples[i].split(/[\/.\-]/);
      if (p.length !== 3) continue;
      var a = +p[0], b = +p[1];
      if (p[0].length === 4 || a > 31) { ymd++; continue; }
      if (a > 12) dmy++;
      else if (b > 12) mdy++;
    }
    if (ymd > dmy && ymd > mdy) return "YMD";
    if (dmy >= mdy && dmy > 0) return "DMY";
    if (mdy > 0) return "MDY";
    return "DMY";
  }

  function numericDate(str, order) {
    var p = str.split(/[\/.\-]/);
    if (p.length !== 3) return null;
    var a = +p[0], b = +p[1], c = +p[2];
    if (p[0].length === 4) return { y: a, mo: b, d: c };
    if (order === "YMD") return { y: a, mo: b, d: c };
    if (order === "MDY") return { y: c, mo: a, d: b };
    return { y: c, mo: b, d: a };
  }

  /* Instagram's own exports print the am/pm marker inverted in some downloads,
     so an evening message arrives labelled morning. dés vu flips it back for
     Instagram only — WhatsApp and Telegram timestamps are read verbatim.
     Mirrors IG_SWAP_AMPM / flip_ampm in des_vu.py; the parity test holds the
     two implementations together, so change both or neither. */
  var IG_SWAP_AMPM = true;

  function flipAmPm(ampm) {
    if (!ampm) return ampm;
    return (ampm[0].toLowerCase() === "a" ? "p" : "a") + ampm.slice(1);
  }

  function clockParts(str) {
    var t = str.toLowerCase().replace(/\./g, "").trim();
    var ap = /([ap])\s*m\b/.exec(t);
    t = t.replace(/[ap]\s*m\b/, "").trim();
    var p = t.split(":");
    return {
      h: hour24(+p[0] || 0, ap ? ap[1] : null),
      mi: +p[1] || 0,
      s: p.length > 2 ? (+p[2] || 0) : 0
    };
  }

  /* Textual timestamps as used by Instagram and Telegram HTML exports. */
  var RE_TG_DATE = /(\d{1,2})\.(\d{1,2})\.(\d{4})[ ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?/;
  var RE_MDY_TEXT = /([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})(?:,|\s)+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap])\.?m\.?/i;
  var RE_DMY_TEXT = /(\d{1,2})\s+([A-Za-z]{3,9}),?\s+(\d{4})(?:,|\s)+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(?:([ap])\.?m\.?)?/i;
  var RE_ISO = /(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/;

  /* swapAmPm inverts the marker before the 12-hour conversion. Only the
     Instagram reader passes it, and only the two 12-hour branches below carry
     a marker at all, so ISO and Telegram timestamps are never touched. */
  function parseTextDate(raw, swapAmPm) {
    var s = clean(raw).replace(/\s+UTC[+-]\d{1,2}:?\d{2}\s*$/i, "").trim();
    var m;
    if ((m = RE_ISO.exec(s))) return mkTs(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6] || 0);
    if ((m = RE_TG_DATE.exec(s))) return mkTs(+m[3], +m[2], +m[1], +m[4], +m[5], +m[6] || 0);
    if ((m = RE_MDY_TEXT.exec(s))) {
      var mo = MONTHS[m[1].slice(0, 4).toLowerCase()] || MONTHS[m[1].slice(0, 3).toLowerCase()];
      if (mo) return mkTs(+m[3], mo, +m[2], hour24(+m[4], swapAmPm ? flipAmPm(m[7]) : m[7]), +m[5], +m[6] || 0);
    }
    if ((m = RE_DMY_TEXT.exec(s))) {
      var mo2 = MONTHS[m[2].slice(0, 4).toLowerCase()] || MONTHS[m[2].slice(0, 3).toLowerCase()];
      if (mo2) return mkTs(+m[3], mo2, +m[1], hour24(+m[4], swapAmPm ? flipAmPm(m[7]) : m[7]), +m[5], +m[6] || 0);
    }
    return null;
  }

  /* ------------------------------------------------------------ whatsapp -- */

  var RE_WA_LINE = new RegExp(
    "^\\u005b?\\s*(\\d{1,4}[\\/.\\-]\\d{1,2}[\\/.\\-]\\d{1,4})" +   // date
    ",?\\s+(\\d{1,2}:\\d{2}(?::\\d{2})?\\s*(?:[apAP]\\.?[mM]\\.?)?)" + // time
    "\\s*\\u005d?\\s*(?:[-–—]\\s*)?([\\s\\S]*)$"            // remainder
  );

  var WA_SYSTEM = [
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
    "left",
    "disappearing messages",
    "you blocked this contact",
    "missed voice call",
    "missed video call",
    "waiting for this message"
  ];

  var WA_MEDIA = [
    "<media omitted>", "<medios omitidos>", "image omitted", "video omitted",
    "audio omitted", "sticker omitted", "gif omitted", "document omitted",
    "contact card omitted", "(file attached)", "null"
  ];

  var WA_DELETED = [
    "this message was deleted", "you deleted this message", "message deleted"
  ];

  function hasAny(lower, list) {
    for (var i = 0; i < list.length; i++) if (lower.indexOf(list[i]) !== -1) return true;
    return false;
  }

  function parseWhatsApp(text, opts) {
    var lines = text.split(/\r?\n/);
    var raw = [], samples = [], cur = null, skipped = 0, i, m;

    for (i = 0; i < lines.length; i++) {
      var line = clean(lines[i]);
      m = RE_WA_LINE.exec(line);
      if (!m) {
        if (cur) cur.body += "\n" + line;          // continuation of a multi-line message
        continue;
      }
      var rest = m[3];
      var head = /^([^:]{1,80}):\s?([\s\S]*)$/.exec(rest);
      if (!head) {
        // A dated line with no "Sender:" is always a WhatsApp notice, never a
        // message. The original appended these to the previous bubble.
        skipped++;
        continue;
      }
      var sender = head[1].trim().replace(/^~\s*/, "");
      if (!sender || hasAny(rest.toLowerCase(), WA_SYSTEM) && rest.length < 160) {
        skipped++;
        continue;
      }
      if (cur) raw.push(cur);
      if (samples.length < 400) samples.push(m[1]);
      cur = { date: m[1], time: m[2], sender: sender, body: head[2] };
    }
    if (cur) raw.push(cur);

    var order = detectOrder(samples, opts && opts.dateOrder);
    var out = [], bad = 0;

    for (i = 0; i < raw.length; i++) {
      var r = raw[i];
      var d = numericDate(r.date, order);
      if (!d) { bad++; continue; }
      var c = clockParts(r.time);
      var ts = mkTs(d.y, d.mo, d.d, c.h, c.mi, c.s);
      if (ts === null) {
        // single-file day/month confusion: retry with the parts swapped
        ts = mkTs(d.y, d.d, d.mo, c.h, c.mi, c.s);
        if (ts === null) { bad++; continue; }
      }
      var body = r.body.trim();
      var low = body.toLowerCase();
      var flags = shareFlag(body);
      if (RE_MEDIA_SHAPE.test(body) || hasAny(low, WA_MEDIA)) flags |= F_MEDIA;
      if (hasAny(low, WA_DELETED) && body.length < 60) flags |= F_DELETED;
      out.push({ ts: ts, sender: r.sender, text: body, plat: P_WP, flags: flags });
    }
    return { messages: out, order: order, skipped: skipped, undated: bad };
  }

  /* ------------------------------------------------------------ html dom -- */

  function doc(html) {
    return new DOMParser().parseFromString(html, "text/html");
  }

  function textOf(el, excludeSelector) {
    if (!el) return "";
    // preserve <br> as newlines before flattening
    var c = el.cloneNode(true);
    if (excludeSelector) {
      var drop = c.querySelectorAll(excludeSelector);
      for (var d = 0; d < drop.length; d++) drop[d].parentNode.removeChild(drop[d]);
    }
    var brs = c.querySelectorAll("br");
    for (var i = 0; i < brs.length; i++) brs[i].replaceWith("\n");
    return clean(c.textContent || "").replace(/[ \t]+\n/g, "\n").trim();
  }

  var IG_NOT_BODY = "._a6-h, ._2pim, ._a6-o, ._2lem, h2";

  function parseInstagramHtml(html) {
    var d = doc(html);
    var blocks = d.querySelectorAll("div._a6-g, div.pam");
    var out = [];
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      var who = b.querySelector("._a6-h, ._2pim, h2");
      var body = b.querySelector("._a6-p, ._2let");
      var when = b.querySelector("._a6-o, ._2lem");
      if (!who || !when) continue;
      var ts = parseTextDate(textOf(when), IG_SWAP_AMPM);
      if (ts === null) continue;
      var sender = fixMeta(textOf(who));
      // Meta nests the author and timestamp *inside* the body container, so
      // the message text has to be read with those subtrees removed or the
      // sender's name ends up glued to the front of every message.
      var txt = fixMeta(textOf(body, IG_NOT_BODY));
      var flags = shareFlag(txt);
      if (!txt || b.querySelector("img, video, audio")) {
        flags |= F_MEDIA;
        if (!txt) txt = "<media omitted>";
      }
      if (!sender) continue;
      out.push({ ts: ts, sender: sender, text: txt, plat: P_IG, flags: flags });
    }
    return { messages: out };
  }

  function parseTelegramHtml(html) {
    var d = doc(html);
    var blocks = d.querySelectorAll("div.message");
    var out = [], last = "";
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      if (b.classList.contains("service")) continue;
      var from = b.querySelector(".from_name");
      if (from) {
        var nm = textOf(from).replace(/\s*via\s+@\S+$/i, "");
        if (nm) last = nm;
      }
      var dateEl = b.querySelector(".date[title], .pull_right.date");
      var ts = dateEl ? (parseTextDate(dateEl.getAttribute("title") || "") ||
                         parseTextDate(textOf(dateEl))) : null;
      if (ts === null) continue;
      var bodyEl = b.querySelector(".text");
      var txt = textOf(bodyEl);
      var flags = shareFlag(txt);
      if (b.querySelector(".media_wrap, .photo_wrap, .video_file_wrap, .sticker_wrap")) {
        flags |= F_MEDIA;
        if (!txt) txt = "<media omitted>";
      }
      if (!txt || !last) continue;
      out.push({ ts: ts, sender: last, text: txt, plat: P_TG, flags: flags });
    }
    return { messages: out };
  }

  function parseHtml(html) {
    // Telegram Desktop and Instagram both ship .html; sniff rather than guess
    // from the filename, which users rename freely.
    if (/class="[^"]*\bfrom_name\b|\bmessage default\b/.test(html)) return parseTelegramHtml(html);
    var ig = parseInstagramHtml(html);
    if (ig.messages.length) return ig;
    return parseTelegramHtml(html);
  }

  /* ---------------------------------------------------------------- json -- */

  function tgText(v) {
    if (typeof v === "string") return v;
    if (Array.isArray(v)) {
      return v.map(function (p) {
        if (typeof p === "string") return p;
        if (p && typeof p.text === "string") return p.text;
        return "";
      }).join("");
    }
    return "";
  }

  function parseJson(src) {
    var data;
    try { data = JSON.parse(src); } catch (e) { return { messages: [], error: "invalid JSON" }; }
    var list = Array.isArray(data) ? data
      : (data && Array.isArray(data.messages)) ? data.messages
      : null;
    if (!list) return { messages: [], error: "no messages array" };

    var out = [];
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (!m || typeof m !== "object") continue;
      var ts = null, sender = "", txt = "", plat = P_IG, flags = 0;

      if (typeof m.timestamp_ms === "number") {            // Instagram / Messenger
        ts = Math.floor(m.timestamp_ms / 1000);
        // stored epoch is real UTC; shift to wall clock of the viewer-neutral frame
        ts = wallClock(ts);
        sender = fixMeta(m.sender_name || "Unknown");
        txt = fixMeta(typeof m.content === "string" ? m.content : "");
        if (m.share) {
          flags |= F_SHARE;
          if (!txt && m.share.share_text) txt = fixMeta(m.share.share_text);
          if (m.share.link) txt = (txt ? txt + "\n" : "") + m.share.link;
        }
        if (m.photos || m.videos || m.audio_files || m.sticker) {
          flags |= F_MEDIA;
          if (!txt) txt = "<media omitted>";
        }
      } else if (m.type === "message" || m.from !== undefined) {   // Telegram
        plat = P_TG;
        if (typeof m.date_unixtime === "string" || typeof m.date_unixtime === "number") {
          ts = wallClock(parseInt(m.date_unixtime, 10));
        } else {
          ts = parseTextDate(m.date || "");
        }
        sender = m.from || m.actor || "Unknown";
        txt = tgText(m.text);
        if (m.photo || m.file || m.media_type || m.sticker_emoji) {
          flags |= F_MEDIA;
          if (!txt) txt = "<media omitted>";
        }
      } else continue;

      if (ts === null || !sender) continue;
      txt = (txt || "").trim();
      if (!txt) continue;
      flags |= shareFlag(txt);
      out.push({ ts: ts, sender: String(sender), text: txt, plat: plat, flags: flags });
    }
    return { messages: out };
  }

  /* Real epoch -> the viewer-neutral wall-clock encoding used everywhere else.
     JSON exports carry true UTC instants; HTML/txt exports carry local wall
     clock. Normalise the former into the latter using the local offset so a
     single archive never mixes the two conventions. */
  function wallClock(epochSec) {
    if (!isFinite(epochSec)) return null;
    var d = new Date(epochSec * 1000);
    return Math.floor(Date.UTC(
      d.getFullYear(), d.getMonth(), d.getDate(),
      d.getHours(), d.getMinutes(), d.getSeconds()
    ) / 1000);
  }

  /* ----------------------------------------------------------------- zip -- */

  function u16(v, o) { return v[o] | (v[o + 1] << 8); }
  function u32(v, o) { return (v[o] | (v[o + 1] << 8) | (v[o + 2] << 16) | (v[o + 3] << 24)) >>> 0; }

  /* Minimal reader for the stored/deflate subset ZIP that chat apps emit.
     Uses DecompressionStream so there is no bundled inflate implementation. */
  async function unzip(buf) {
    var v = new Uint8Array(buf), i, eocd = -1;
    for (i = v.length - 22; i >= 0 && i > v.length - 66000; i--) {
      if (u32(v, i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("not a zip file");
    var count = u16(v, eocd + 10), off = u32(v, eocd + 16), files = [];

    for (i = 0; i < count; i++) {
      if (u32(v, off) !== 0x02014b50) break;
      var method = u16(v, off + 10);
      var csize = u32(v, off + 20);
      var nlen = u16(v, off + 28), elen = u16(v, off + 30), clen = u16(v, off + 32);
      var lho = u32(v, off + 42);
      var name = new TextDecoder("utf-8").decode(v.subarray(off + 46, off + 46 + nlen));
      off += 46 + nlen + elen + clen;
      if (name.endsWith("/") || /(^|\/)(__MACOSX|\.)/.test(name)) continue;

      var ln = u16(v, lho + 26), le = u16(v, lho + 28);
      var start = lho + 30 + ln + le;
      var raw = v.subarray(start, start + csize);
      var bytes;
      if (method === 0) {
        bytes = raw;
      } else if (method === 8) {
        var ds = new DecompressionStream("deflate-raw");
        var ab = await new Response(new Blob([raw]).stream().pipeThrough(ds)).arrayBuffer();
        bytes = new Uint8Array(ab);
      } else continue;
      files.push({ name: name.split("/").pop(), bytes: bytes });
    }
    return files;
  }

  /* -------------------------------------------------------------- ingest -- */

  function extOf(name) {
    var m = /\.([a-z0-9]+)$/i.exec(name || "");
    return m ? m[1].toLowerCase() : "";
  }

  function parseOne(name, content, opts) {
    var ext = extOf(name);
    if (ext === "txt") return parseWhatsApp(content, opts);
    if (ext === "html" || ext === "htm") return parseHtml(content);
    if (ext === "json") return parseJson(content);
    // unknown extension: sniff the content
    if (/^\s*[[{]/.test(content)) return parseJson(content);
    if (/<html|<div/i.test(content)) return parseHtml(content);
    return parseWhatsApp(content, opts);
  }

  function normName(s) {
    return collapse(clean(String(s || "")).replace(/^~\s*/, "")).toLowerCase();
  }

  /* The dedup key below carries platform + minute + sender + normalised body +
     an intra-minute sequence number. The original omitted the sender and the
     platform, so two people saying "ok" in the same minute collapsed into one
     key and the second message was silently dropped as a duplicate. */
  function ingest(files, opts) {
    opts = opts || {};
    var seen = new Set(), merged = [], bundles = [], counts = new Map();

    for (var f = 0; f < files.length; f++) {
      var file = files[f];
      var res;
      try {
        res = parseOne(file.name, file.content, opts);
      } catch (e) {
        bundles.push({ file: file.name, parsed: 0, added: 0, dups: 0, error: String(e.message || e) });
        continue;
      }
      var msgs = res.messages || [];
      var perMinute = new Map(), added = 0, dups = 0;

      for (var i = 0; i < msgs.length; i++) {
        var m = msgs[i];
        var bucket = m.plat + "|" + (m.ts - (m.ts % 60)) + "|" + normName(m.sender) + "|" +
          collapse(m.text.toLowerCase());
        var seq = (perMinute.get(bucket) || 0) + 1;
        perMinute.set(bucket, seq);
        var key = bucket + "|" + seq;
        if (seen.has(key)) { dups++; continue; }
        seen.add(key);
        merged.push(m);
        counts.set(m.sender, (counts.get(m.sender) || 0) + 1);
        added++;
      }
      bundles.push({
        file: file.name,
        parsed: msgs.length,
        added: added,
        dups: dups,
        order: res.order || null,
        skipped: res.skipped || 0,
        error: res.error || null
      });
    }

    merged.sort(function (a, b) { return a.ts - b.ts; });

    var senders = Array.from(counts.entries()).sort(function (a, b) { return b[1] - a[1]; });
    var mine = new Set((opts.me || []).map(normName).filter(Boolean));
    if (!mine.size) {
      for (var s = 0; s < senders.length; s++) {
        var n = normName(senders[s][0]);
        if (n === "you" || n === "me" || n === "myself") mine.add(n);
      }
    }

    var themName = opts.them || null, meName = opts.myAlias || null;
    if (!mine.size && senders.length >= 2) {
      // no hint at all: the *less* frequent sender is the safer default for
      // "me", because exports are usually of someone else's chat log.
      mine.add(normName(senders[senders.length - 1][0]));
    }
    var others = senders.filter(function (p) { return !mine.has(normName(p[0])); });
    themName = themName || (others.length ? others[0][0] : "Them");
    meName = meName || "You";

    var names = [], nameIx = new Map();
    function nameIdx(n) {
      if (!nameIx.has(n)) { nameIx.set(n, names.length); names.push(n); }
      return nameIx.get(n);
    }

    var rows = new Array(merged.length);
    for (var k = 0; k < merged.length; k++) {
      var mm = merged[k];
      var isMe = mine.has(normName(mm.sender));
      rows[k] = [
        mm.ts,
        isMe ? 1 : 0,
        nameIdx(isMe ? meName : (opts.them ? themName : mm.sender)),
        mm.plat,
        mm.flags,
        mm.text
      ];
    }

    var senderCounts = {};
    senders.forEach(function (p) { senderCounts[p[0]] = p[1]; });

    return {
      v: 3,
      meta: {
        name: "dés vu",
        version: root.DESVU_VERSION || "3.0.0",
        generated: new Date().toISOString(),
        source: opts.source || "browser"
      },
      names: names,
      participants: {
        me: meName,
        them: themName,
        myRaw: Array.from(mine),
        senderCounts: senderCounts
      },
      bundles: bundles,
      config: { gapHours: opts.gapHours || 6 },
      msgs: rows
    };
  }

  root.DesVuEngine = {
    PLATFORMS: PLATFORMS,
    F_MEDIA: F_MEDIA,
    F_DELETED: F_DELETED,
    F_SHARE: F_SHARE,
    clean: clean,
    fixMeta: fixMeta,
    parseOne: parseOne,
    parseWhatsApp: parseWhatsApp,
    parseHtml: parseHtml,
    parseJson: parseJson,
    unzip: unzip,
    extOf: extOf,
    normName: normName,
    ingest: ingest
  };
})(typeof self !== "undefined" ? self : this);
