/* ==========================================================================
   dés vu — browser runtime
   Renders a payload + analytics into the archive UI. Shared verbatim by the
   compiled standalone archive and the drag-and-drop web app.
   ========================================================================== */
(function (root, doc) {
  "use strict";

  var A = root.DesVuAnalytics;
  var PLAT = ["wp", "ig", "tg"];
  var PLAT_NAME = { wp: "WhatsApp", ig: "Instagram", tg: "Telegram" };
  var F_MEDIA = 1, F_DELETED = 2, F_SHARE = 4;
  var SIDE_ME = 1;

  var DV = root.DV = root.DV || {};

  var S = {
    payload: null,
    stats: null,
    mode: "sessions",
    platform: "all",
    query: "",
    hits: [],
    hitAt: -1,
    collapsed: new Set(),
    expanded: new Set(),
    rawCaption: new Set(),
    topics: null,
    rows: [],
    total: 0,
    measured: new Map(),
    swap: false,
    gapHours: 6,
    panel: "chronicle",
    raf: false
  };
  DV.state = S;

  /* ----------------------------------------------------------------- dom -- */

  function $(sel, ctx) { return (ctx || doc).querySelector(sel); }
  function $$(sel, ctx) { return Array.prototype.slice.call((ctx || doc).querySelectorAll(sel)); }

  function el(tag, attrs, kids) {
    var node = doc.createElement(tag);
    if (attrs) for (var k in attrs) {
      if (k === "class") node.className = attrs[k];
      else if (k === "text") node.textContent = attrs[k];
      else if (k === "html") node.innerHTML = attrs[k];
      else if (k.slice(0, 2) === "on") node.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] != null) node.setAttribute(k, attrs[k]);
    }
    if (kids) kids.forEach(function (c) { if (c) node.appendChild(c); });
    return node;
  }

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function nf(n) { return (n || 0).toLocaleString(); }
  function pct(a, b) { return Math.round((a / Math.max(1, b)) * 1000) / 10; }

  /* ---------------------------------------------------------- primitives -- */

  /* A gentler gamma than the usual 0.6: at 0.6 a count of 2 and a count of 17
     landed on the same step, which defeats the point of a heatmap. */
  function rampIndex(v, max) {
    if (!v) return 0;
    var f = Math.pow(Math.min(1, v / Math.max(1, max)), 0.8);
    return Math.min(7, Math.max(1, Math.ceil(f * 7)));
  }

  function rampStep(v, max, ramp) {
    return "var(--seq-" + ramp + "-" + rampIndex(v, max) + ")";
  }

  /* data-step lets the stylesheet flip the label ink on the deep end of the
     ramp, in whichever direction the current theme runs. */
  function heatCell(v, max, ramp, tip) {
    var step = rampIndex(v, max);
    return '<td class="dv-cell" data-step="' + step + '" data-v="' + v +
      '" style="background:var(--seq-' + ramp + "-" + step + ')" data-tip="' + tip + '">' +
      (v || "") + "</td>";
  }

  function splitBar(them, me) {
    var total = Math.max(1, them + me);
    var t = (them / total) * 100, m = 100 - t;
    return '<div class="dv-split" role="img" aria-label="' +
      esc(them + " from " + S.payload.participants.them + ", " + me + " from " + S.payload.participants.me) +
      '"><i style="width:' + t.toFixed(1) + '%"></i><i style="width:' + m.toFixed(1) + '%"></i></div>';
  }

  function splitLabels(them, me) {
    var total = Math.max(1, them + me);
    return '<div class="dv-split__labels"><span>' + esc(S.payload.participants.them) + ' ' + nf(them) +
      ' · ' + pct(them, total) + '%</span><span>' + esc(S.payload.participants.me) + ' ' + nf(me) +
      ' · ' + pct(me, total) + '%</span></div>';
  }

  function legend() {
    return '<div class="dv-legend"><span><i class="dv-swatch-them"></i>' + esc(S.payload.participants.them) +
      '</span><span><i class="dv-swatch-me"></i>' + esc(S.payload.participants.me) + '</span></div>';
  }

  /* count-up on first paint, honouring reduced-motion */
  function countUp(node, value) {
    var reduce = root.matchMedia && root.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce || value < 2) { node.textContent = nf(value); return; }
    var start = performance.now(), dur = 850;
    function tick(now) {
      var p = Math.min(1, (now - start) / dur);
      var eased = 1 - Math.pow(1 - p, 3);
      node.textContent = nf(Math.round(value * eased));
      if (p < 1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  /* --------------------------------------------------------------- toast -- */

  var toastNode = null, toastTimer = null;
  function toast(msg) {
    if (!toastNode) { toastNode = el("div", { class: "dv-toast", role: "status" }); doc.body.appendChild(toastNode); }
    toastNode.textContent = msg;
    toastNode.classList.add("is-on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastNode.classList.remove("is-on"); }, 2600);
  }
  DV.toast = toast;

  /* ------------------------------------------------------------- tooltip -- */

  var tipNode = null;
  function initTooltips() {
    tipNode = el("div", { class: "dv-tip", role: "tooltip" });
    doc.body.appendChild(tipNode);
    doc.addEventListener("mouseover", function (e) {
      var t = e.target.closest && e.target.closest("[data-tip]");
      if (!t) return;
      tipNode.innerHTML = t.getAttribute("data-tip");
      tipNode.classList.add("is-on");
      place(e);
    });
    doc.addEventListener("mousemove", function (e) {
      if (tipNode.classList.contains("is-on")) place(e);
    });
    doc.addEventListener("mouseout", function (e) {
      if (e.target.closest && e.target.closest("[data-tip]")) tipNode.classList.remove("is-on");
    });
    function place(e) {
      var pad = 14, w = tipNode.offsetWidth, h = tipNode.offsetHeight;
      var x = Math.min(root.innerWidth - w - 8, e.clientX + pad);
      var y = e.clientY - h - pad;
      if (y < 8) y = e.clientY + pad;
      tipNode.style.left = Math.max(8, x) + "px";
      tipNode.style.top = y + "px";
    }
  }

  /* spotlight cards follow the pointer */
  function initSpotlight() {
    doc.addEventListener("pointermove", function (e) {
      var c = e.target.closest && e.target.closest(".dv-card--spot");
      if (!c) return;
      var r = c.getBoundingClientRect();
      c.style.setProperty("--mx", (e.clientX - r.left) + "px");
      c.style.setProperty("--my", (e.clientY - r.top) + "px");
    }, { passive: true });
  }

  /* ========================================================================
     chronicle: row model + virtual scroller
     ======================================================================== */

  var H_DATE = 58, H_SESSION = 42;

  function estimateMsgHeight(text, media, grouped) {
    var chrome = grouped ? 26 : 46;
    if (media) return chrome + 20;
    var lines = 0, parts = String(text).split("\n");
    for (var i = 0; i < parts.length; i++) lines += Math.max(1, Math.ceil(parts[i].length / 46));
    return chrome + Math.min(lines, 40) * 22;
  }

  function matches(i) {
    var q = S.query;
    if (!q) return true;
    var m = S.payload.msgs[i];
    if ((m[5] || "").toLowerCase().indexOf(q) !== -1) return true;
    if ((S.payload.names[m[2]] || "").toLowerCase().indexOf(q) !== -1) return true;
    return S.stats.view.date(i).dateShort.toLowerCase().indexOf(q) !== -1;
  }

  function rowKey(r) {
    if (r.type === "msg") return "m" + r.i + (r.grouped ? "g" : "") + (r.collapsed ? "c" : "");
    return r.type === "date" ? "d" + r.iso : "s" + r.sid;
  }

  function rowHeight(r) {
    return S.measured.get(rowKey(r)) || r.est;
  }

  function buildRows() {
    var p = S.payload, st = S.stats, rows = [], hits = [];
    var lastIso = null, matched = 0, prev = -1;

    function pushDate(i) {
      var d = st.view.date(i);
      if (d.iso === lastIso) return;
      lastIso = d.iso;
      prev = -1;
      rows.push({ type: "date", iso: d.iso, monthKey: d.monthKey, full: d.dateFull, short: d.dateShort, est: H_DATE });
    }
    /* Consecutive messages from the same speaker within ten minutes are one
       visual run: the name is printed once and the spacing tightens, so the
       eye follows the conversation instead of re-reading a header per line. */
    function pushMsg(i) {
      var m = p.msgs[i];
      var grouped = prev >= 0 &&
        st.view.side[prev] === st.view.side[i] &&
        p.msgs[prev][2] === m[2] &&
        p.msgs[prev][3] === m[3] &&
        (m[0] - p.msgs[prev][0]) <= 600;
      var collapsed = isCollapsible(m) && !S.expanded.has(i);
      rows.push({
        type: "msg", i: i, grouped: grouped, collapsed: collapsed,
        est: estimateMsgHeight(collapsed ? "x".repeat(90) : m[5], m[4] & F_MEDIA, grouped)
      });
      prev = i;
      if (S.query) hits.push(rows.length - 1);
    }

    if (S.mode === "sessions") {
      var sessions = st.temporal.sessions;
      for (var s = 0; s < sessions.length; s++) {
        var sess = sessions[s];
        if (S.platform !== "all" && PLAT[sess.plat] !== S.platform) continue;
        var keep = [];
        for (var k = 0; k < sess.idx.length; k++) if (matches(sess.idx[k])) keep.push(sess.idx[k]);
        if (!keep.length) continue;
        matched += keep.length;
        pushDate(keep[0]);
        var collapsed = S.collapsed.has(sess.id);
        rows.push({
          type: "session", sid: sess.id, plat: PLAT[sess.plat], count: keep.length,
          time: st.view.time(keep[0]), collapsed: collapsed, est: H_SESSION
        });
        prev = -1;
        if (!collapsed) for (var j = 0; j < keep.length; j++) pushMsg(keep[j]);
      }
    } else {
      for (var i = 0; i < p.msgs.length; i++) {
        if (S.platform !== "all" && PLAT[p.msgs[i][3]] !== S.platform) continue;
        if (!matches(i)) continue;
        matched++;
        pushDate(i);
        pushMsg(i);
      }
    }

    var top = 0;
    for (var r = 0; r < rows.length; r++) { rows[r].top = top; top += rowHeight(rows[r]); }
    S.rows = rows;
    S.total = top + 40;
    S.hits = hits;
    if (S.hitAt >= hits.length) S.hitAt = hits.length ? 0 : -1;

    var spacer = $("#dv-spacer");
    if (spacer) spacer.style.height = S.total + "px";
    var counter = $("#dv-count");
    if (counter) counter.textContent = nf(matched) + " shown";
    var nav = $("#dv-hitpos");
    if (nav) nav.textContent = S.query ? (hits.length ? (S.hitAt + 1) + "/" + nf(hits.length) : "0/0") : "";
    paint();
  }
  DV.buildRows = buildRows;

  function relayoutFrom(index) {
    var top = S.rows[index].top;
    for (var r = index; r < S.rows.length; r++) { S.rows[r].top = top; top += rowHeight(S.rows[r]); }
    S.total = top + 40;
    var spacer = $("#dv-spacer");
    if (spacer) spacer.style.height = S.total + "px";
  }

  function findStart(scrollTop) {
    var lo = 0, hi = S.rows.length - 1, best = 0;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (S.rows[mid].top + rowHeight(S.rows[mid]) >= scrollTop) { best = mid; hi = mid - 1; }
      else lo = mid + 1;
    }
    return best;
  }

  var LONG_MESSAGE = 280;     // any message this long is worth folding away
  var LONG_CAPTION = 140;     // a share only folds once its caption is large

  /* A reel with a four-word caption is better shown in full — folding it would
     make the bubble longer than the thing it replaced. */
  function isCollapsible(m) {
    var len = (m[5] || "").length;
    return (m[4] & F_SHARE) ? len > LONG_CAPTION : len > LONG_MESSAGE;
  }

  function shareLabel(text) {
    if (/\/(?:reel|reels)\//i.test(text) || /youtube\.com\/shorts/i.test(text)) return "sent a reel";
    if (/tiktok\.com\/@/i.test(text)) return "sent a TikTok";
    if (/\/tv\//i.test(text)) return "sent a video";
    if (/\/p\//i.test(text)) return "sent a post";
    return "shared a link";
  }

  /* ---- caption de-bloat -------------------------------------------------
     A shared reel arrives carrying the creator's whole marketing apparatus:
     hashtag walls, follow-for-more lines, credit chains, tag-a-friend bait.
     None of that is conversation. It is stripped for DISPLAY ONLY — the
     payload keeps the raw text, so search, the lexicon and every statistic
     still see each word, a search hit still shows the untouched caption, and
     the raw text is one click away. */
  var RE_PROMO = new RegExp([
    "follow\\s+(?:@|us\\b|me\\b|for\\b)",
    "turn\\s+on\\s+(?:post\\s+)?notification",
    "link\\s+in\\s+(?:my\\s+|our\\s+)?bio",
    "dm\\s+(?:me\\s+|us\\s+)?(?:for|to)\\b",
    "(?:credits?|courtesy|cr)\\s*[:\\-]",
    "(?:all\\s+)?(?:rights|credits?)\\s+(?:go\\s+)?to\\b",
    "(?:no\\s+)?copyright\\s+(?:infringement|disclaimer)",
    "tag\\s+(?:someone|a\\s+friend|your|that)",
    "double\\s*tap\\b",
    "save\\s+(?:this|it)\\b",
    "share\\s+(?:this|it)\\s+with",
    "comment\\s+[\"'\u201c\u2018]?\\w+[\"'\u201d\u2019]?\\s+(?:below|and|to)\\b",
    "paid\\s+partnership|sponsored\\s+by|promo\\s*code",
    "use\\s+code\\s+\\w+",
    "swipe\\s+(?:up|left|right)\\b",
    "check\\s+(?:out\\s+)?(?:my|our)\\s+(?:bio|link|page)"
  ].join("|"), "i");

  var RE_TAGGY = /[#@][^\s#@]+/g;
  var RE_TAIL_TAGS = /(?:\s*#[^\s#]+){2,}\s*$/;
  var RE_EMOJI_RUN = (function () {
    try {
      return new RegExp("(?:\\p{Extended_Pictographic}(?:\\uFE0F|\\p{Emoji_Modifier})?\\s*){4,}", "gu");
    } catch (e) {
      return /(?:[\u2600-\u27bf\ud83c-\ud83e][\ud000-\udfff]?\s*){4,}/g;
    }
  })();

  function stripLinks(text) {
    return String(text || "").replace(RE_LINK, " ").replace(/\s+/g, " ").trim();
  }

  function deBloat(text) {
    var lines = String(text || "").split(/\r?\n/), kept = [], i, line, tags, bare;
    for (i = 0; i < lines.length; i++) {
      line = lines[i].replace(RE_LINK, " ").replace(/\s+/g, " ").trim();
      if (!line) continue;
      if (RE_PROMO.test(line)) continue;
      tags = line.match(RE_TAGGY) || [];
      bare = line.replace(RE_TAGGY, " ").replace(/\s+/g, " ").trim();
      // a line that is mostly tags is a wall, not a sentence
      if (tags.length && !bare) continue;
      if (tags.length >= 3 && bare.length < line.length / 3) continue;
      line = line.replace(RE_TAIL_TAGS, "").trim();
      if (line) kept.push(line);
    }
    return kept.join(" ").replace(RE_EMOJI_RUN, " ").replace(/\s+/g, " ").trim();
  }

  var captionCache = new Map();
  function cleanCaption(i, text) {
    if (captionCache.has(i)) return captionCache.get(i);
    var v = deBloat(text);
    if (captionCache.size > 4000) captionCache.clear();
    captionCache.set(i, v);
    return v;
  }

  /* Offered only when de-bloating actually removed something. */
  function rawToggle(i, text, showRaw) {
    if (cleanCaption(i, text) === stripLinks(text)) return "";
    return ' <button class="dv-more" data-raw="' + i + '">' +
      (showRaw ? "hide raw caption" : "raw caption") + "</button>";
  }

  /* A shared reel carries its whole caption. Printing it in full buries the
     conversation, so it collapses to the label and an opening fragment — the
     text itself is untouched in the payload, so search still finds it, and a
     match forces the bubble open so the hit is visible. */
  function messageBody(m, i) {
    var text = m[5] || "";
    var share = (m[4] & F_SHARE) !== 0;
    var showRaw = S.rawCaption.has(i);

    if (!isCollapsible(m)) {
      if (!share) return highlight(text);
      // short caption: keep it, but swap the bare permalink for the label
      var rest = showRaw ? stripLinks(text) : cleanCaption(i, text);
      return '<span class="dv-share">' + esc(shareLabel(text)) + "</span>" +
        (rest ? '<span class="dv-share__peek">' + highlight(rest) + "</span>" : "") +
        rawToggle(i, text, showRaw);
    }

    var hit = S.query && text.toLowerCase().indexOf(S.query) !== -1;
    if (S.expanded.has(i) || hit) {
      // a search hit always shows the untouched caption, so the match is visible
      var full = (share && !showRaw && !hit) ? cleanCaption(i, text) : text;
      return highlight(full) +
        (share && !hit ? rawToggle(i, text, showRaw) : "") +
        ' <button class="dv-more" data-more="' + i + '">show less</button>';
    }
    var peek = (share ? cleanCaption(i, text) : stripLinks(text)).slice(0, 80);
    var label = share ? shareLabel(text) : "long message";
    return '<span class="dv-share' + (share ? "" : " dv-share--plain") + '">' + esc(label) + "</span>" +
      (peek ? '<span class="dv-share__peek">' + esc(peek) + "…</span>" : "") +
      '<button class="dv-more" data-more="' + i + '">' +
      (share ? "show caption" : "show all") + "</button>";
  }

  var RE_LINK = /https?:\/\/\S+|www\.\S+/gi;

  function renderMsg(r) {
    var p = S.payload, m = p.msgs[r.i], st = S.stats;
    var side = st.view.side[r.i] === SIDE_ME ? "me" : "them";
    var d = st.view.date(r.i);
    var plat = PLAT[m[3]];
    var media = (m[4] & F_MEDIA) !== 0, deleted = (m[4] & F_DELETED) !== 0;
    var body;
    if (media) {
      body = '<span class="dv-bubble__media">attachment — ' + esc(m[5]) + "</span>";
    } else if (deleted) {
      body = '<span class="dv-bubble__media">' + esc(m[5]) + "</span>";
    } else {
      body = messageBody(m, r.i);
    }
    // The name heads a run, not every line; the platform rides along as a dot
    // with a label for assistive tech rather than another block of mono text.
    var who = r.grouped ? "" :
      '<p class="dv-bubble__who"><i class="dv-dot dv-dot--' + plat + '" aria-hidden="true"></i>' +
      esc(p.names[m[2]]) + '<span class="dv-sr"> on ' + PLAT_NAME[plat] + "</span></p>";
    // The timestamp floats after the text, so it settles on the last line when
    // there is room instead of stretching a header across the bubble.
    var when = '<time class="dv-bubble__when" datetime="' + d.iso + '">' +
      esc(st.view.time(r.i)) + "</time>";

    return '<div class="dv-msg dv-msg--' + side + (r.grouped ? " is-run" : "") +
      '" data-i="' + r.i + '"><div class="dv-bubble">' + who +
      '<div class="dv-bubble__text">' + body + when + "</div></div></div>";
  }

  /* Highlight on the raw string, escaping each fragment, so a query containing
     & or < still matches (the original searched the escaped HTML). */
  function highlight(text) {
    var q = S.query;
    if (!q) return esc(text);
    var src = String(text), lower = src.toLowerCase(), out = "", at = 0;
    while (true) {
      var hit = lower.indexOf(q, at);
      if (hit === -1) break;
      out += esc(src.slice(at, hit)) + '<mark class="dv-hit">' + esc(src.slice(hit, hit + q.length)) + "</mark>";
      at = hit + q.length;
    }
    return out + esc(src.slice(at));
  }

  function renderRow(r) {
    if (r.type === "date") {
      var parts = r.full.split(",");
      return '<div class="dv-daymark" data-iso="' + r.iso + '"><span class="dv-daychip">' +
        "<span>" + esc(parts[0]) + "</span><b>" + esc((parts[1] || r.short).trim()) + "</b></span></div>";
    }
    if (r.type === "session") {
      return '<button class="dv-session dv-session--' + r.plat + '" data-sid="' + r.sid +
        '" aria-expanded="' + (!r.collapsed) + '">' +
        '<span class="dv-session__caret" aria-hidden="true">▾</span>' +
        '<span class="dv-tag dv-tag--' + r.plat + '">' + PLAT_NAME[r.plat] + "</span>" +
        "<span>" + esc(r.time) + "</span>" +
        '<span class="dv-session__count">' + r.count + " msg" + (r.count === 1 ? "" : "s") + "</span></button>";
    }
    return renderMsg(r);
  }

  function paint() {
    var vp = $("#dv-viewport"), box = $("#dv-rows");
    if (!vp || !box) return;
    if (!S.rows.length) {
      box.style.transform = "translateY(0)";
      box.innerHTML = '<div class="dv-empty">No messages match that filter.</div>';
      return;
    }
    var scrollTop = vp.scrollTop, vh = vp.clientHeight || 700;
    var start = Math.max(0, findStart(scrollTop) - 4);
    var limit = scrollTop + vh + 600, end = start;
    while (end < S.rows.length && S.rows[end].top < limit) end++;
    end = Math.min(S.rows.length, end + 4);

    var html = "";
    for (var i = start; i < end; i++) html += renderRow(S.rows[i]);
    box.style.transform = "translateY(" + S.rows[start].top + "px)";
    box.innerHTML = html;

    measure(start, end, scrollTop, vp);
    markActiveHit();
    updateStickyDate(start);
  }
  DV.paint = paint;

  /* Estimated heights drift from real ones; measure what was painted, store
     the truth, and correct the layout (adjusting scrollTop when the change is
     above the viewport so the content does not jump under the reader). */
  function measure(start, end, scrollTop, vp) {
    var kids = $("#dv-rows").children, changedAt = -1, driftAbove = 0;
    for (var i = 0; i < kids.length; i++) {
      var r = S.rows[start + i];
      if (!r) break;
      var h = kids[i].offsetHeight;
      if (!h) continue;
      var key = rowKey(r);
      var prev = rowHeight(r);
      if (Math.abs(prev - h) > 1) {
        S.measured.set(key, h);
        if (changedAt < 0) changedAt = start + i;
        if (r.top + prev <= scrollTop) driftAbove += h - prev;
      }
    }
    if (changedAt >= 0) {
      relayoutFrom(changedAt);
      if (driftAbove) vp.scrollTop = scrollTop + driftAbove;
    }
  }

  function updateStickyDate(start) {
    var chip = $("#dv-sticky");
    if (!chip) return;
    for (var i = start; i >= 0; i--) {
      if (S.rows[i] && S.rows[i].type === "date") {
        chip.innerHTML = '<span class="dv-daychip"><b>' + esc(S.rows[i].short) + "</b></span>";
        chip.classList.toggle("is-on", $("#dv-viewport").scrollTop > 60);
        return;
      }
    }
    chip.classList.remove("is-on");
  }

  function markActiveHit() {
    if (S.hitAt < 0 || !S.hits.length) return;
    var row = S.rows[S.hits[S.hitAt]];
    if (!row || row.type !== "msg") return;
    var node = $('#dv-rows [data-i="' + row.i + '"] mark');
    if (node) node.classList.add("dv-hit--active");
  }

  function scrollToRow(index, align) {
    var vp = $("#dv-viewport");
    if (!vp || !S.rows[index]) return;
    var target = S.rows[index].top - (align === "center" ? vp.clientHeight / 3 : 8);
    vp.scrollTop = Math.max(0, target);
    paint();
  }

  DV.jumpToIndex = function (msgIndex) {
    switchPanel("chronicle");
    var pos = -1;
    for (var r = 0; r < S.rows.length; r++) {
      if (S.rows[r].type === "msg" && S.rows[r].i >= msgIndex) { pos = r; break; }
    }
    if (pos < 0) return;
    scrollToRow(pos, "center");
    var node = $('#dv-rows [data-i="' + S.rows[pos].i + '"] .dv-bubble');
    if (node) {
      node.animate(
        [{ outline: "2px solid var(--accent)" }, { outline: "2px solid transparent" }],
        { duration: 1600, easing: "ease-out" }
      );
    }
  };

  DV.jumpToMonth = function (monthKey) {
    switchPanel("chronicle");
    for (var r = 0; r < S.rows.length; r++) {
      if (S.rows[r].type === "date" && S.rows[r].monthKey === monthKey) { scrollToRow(r); return; }
    }
    toast("No messages in that month with the current filters.");
  };

  DV.jumpToDate = function (iso) {
    switchPanel("chronicle");
    for (var r = 0; r < S.rows.length; r++) {
      if (S.rows[r].type === "date" && S.rows[r].iso >= iso) { scrollToRow(r); return; }
    }
  };

  DV.searchFor = function (word) {
    var input = $("#dv-search");
    if (!input) return;
    input.value = word;
    S.query = word.toLowerCase();
    S.hitAt = 0;
    switchPanel("chronicle");
    buildRows();
    if (S.hits.length) scrollToRow(S.hits[0], "center");
  };

  function stepHit(dir) {
    if (!S.hits.length) return;
    S.hitAt = (S.hitAt + dir + S.hits.length) % S.hits.length;
    scrollToRow(S.hits[S.hitAt], "center");
    var nav = $("#dv-hitpos");
    if (nav) nav.textContent = (S.hitAt + 1) + "/" + nf(S.hits.length);
  }


  /* ========================================================================
     charts
     Two shapes, both drawn from figures the panels already computed. SVG with
     CSS variables, so they theme themselves and need no library.
     ======================================================================== */

  var reduceMotion = root.matchMedia && root.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* Smoothing that cannot overshoot: the control points sit on the horizontal
     through each end, so a curve never invents a value outside its segment. */
  function smoothPath(pts) {
    if (!pts.length) return "";
    var d = "M" + pts[0][0].toFixed(1) + "," + pts[0][1].toFixed(1);
    for (var i = 1; i < pts.length; i++) {
      var p0 = pts[i - 1], p1 = pts[i], dx = (p1[0] - p0[0]) / 3;
      d += "C" + (p0[0] + dx).toFixed(1) + "," + p0[1].toFixed(1) +
           " " + (p1[0] - dx).toFixed(1) + "," + p1[1].toFixed(1) +
           " " + p1[0].toFixed(1) + "," + p1[1].toFixed(1);
    }
    return d;
  }

  function niceCeil(v) {
    if (v <= 0) return 1;
    var mag = Math.pow(10, Math.floor(Math.log10(v)));
    var n = v / mag;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
  }

  /* Stacked area over time: them on the baseline, me above, total at the top. */
  function streamChart(rows) {
    if (rows.length < 2) return '<p class="dv-empty">Not enough months to plot.</p>';
    var W = 760, H = 230, padL = 46, padR = 14, padT = 14, padB = 26;
    var iw = W - padL - padR, ih = H - padT - padB;
    var max = niceCeil(Math.max.apply(null, rows.map(function (r) { return r.all; })));
    var x = function (i) { return padL + (rows.length === 1 ? iw / 2 : (i / (rows.length - 1)) * iw); };
    var y = function (v) { return padT + ih - (v / max) * ih; };

    var themPts = rows.map(function (r, i) { return [x(i), y(r.them)]; });
    var totalPts = rows.map(function (r, i) { return [x(i), y(r.all)]; });
    var base = padT + ih;

    var themArea = smoothPath(themPts) + "L" + x(rows.length - 1).toFixed(1) + "," + base +
      "L" + x(0).toFixed(1) + "," + base + "Z";
    var totalArea = smoothPath(totalPts) + "L" + x(rows.length - 1).toFixed(1) + "," + base +
      "L" + x(0).toFixed(1) + "," + base + "Z";

    var grid = "", ticks = 4, t;
    for (t = 0; t <= ticks; t++) {
      var gv = (max / ticks) * t, gy = y(gv);
      grid += '<line x1="' + padL + '" x2="' + (W - padR) + '" y1="' + gy.toFixed(1) +
        '" y2="' + gy.toFixed(1) + '" class="dv-g-grid"/>' +
        '<text x="' + (padL - 8) + '" y="' + (gy + 3.5).toFixed(1) +
        '" class="dv-g-axis" text-anchor="end">' + nf(Math.round(gv)) + "</text>";
    }

    var step = Math.max(1, Math.ceil(rows.length / 7)), xlab = "";
    for (var i = 0; i < rows.length; i += step) {
      xlab += '<text x="' + x(i).toFixed(1) + '" y="' + (H - 8) +
        '" class="dv-g-axis" text-anchor="middle">' + esc(rows[i].label) + "</text>";
    }

    var hot = rows.map(function (r, i) {
      return '<rect class="dv-g-hit" x="' + (x(i) - iw / (rows.length * 2) - 1).toFixed(1) +
        '" y="' + padT + '" width="' + (iw / rows.length + 2).toFixed(1) + '" height="' + ih +
        '" data-tip="<b>' + esc(r.label) + "</b><br>" + esc(S.payload.participants.them) + " " + nf(r.them) +
        "<br>" + esc(S.payload.participants.me) + " " + nf(r.me) + "<br>total " + nf(r.all) +
        '" data-month="' + r.key + '"/>';
    }).join("");

    var anim = reduceMotion ? "" : ' class="dv-g-draw"';
    return '<svg class="dv-graph" viewBox="0 0 ' + W + " " + H + '" role="img" ' +
      'aria-label="Messages per month, stacked by speaker">' +
      grid +
      '<path d="' + totalArea + '" class="dv-g-fill-me"/>' +
      '<path d="' + themArea + '" class="dv-g-fill-them"/>' +
      '<path d="' + smoothPath(totalPts) + '" class="dv-g-line-me"' + anim + "/>" +
      '<path d="' + smoothPath(themPts) + '" class="dv-g-line-them"' + anim + "/>" +
      xlab + hot + "</svg>";
  }

  /* The day is a cycle, so the hours are drawn on a circle rather than a row:
     each spoke is one hour, split between the two speakers. */
  function radialClock(them, me) {
    var size = 300, c = size / 2, r0 = 52, r1 = 138;
    var max = 1;
    for (var h = 0; h < 24; h++) max = Math.max(max, them[h] + me[h]);

    function pt(angleDeg, rad) {
      var a = (angleDeg - 90) * Math.PI / 180;
      return [(c + rad * Math.cos(a)).toFixed(2), (c + rad * Math.sin(a)).toFixed(2)];
    }
    function sector(a0, a1, rin, rout) {
      var p1 = pt(a0, rout), p2 = pt(a1, rout), p3 = pt(a1, rin), p4 = pt(a0, rin);
      var large = (a1 - a0) > 180 ? 1 : 0;
      return "M" + p1 + "A" + rout + "," + rout + " 0 " + large + " 1 " + p2 +
        "L" + p3 + "A" + rin + "," + rin + " 0 " + large + " 0 " + p4 + "Z";
    }

    var wedge = 360 / 24, gap = 2.6, spokes = "";
    for (h = 0; h < 24; h++) {
      var a0 = h * wedge + gap / 2, a1 = (h + 1) * wedge - gap / 2;
      var total = them[h] + me[h];
      // a quiet hour is still an hour: give every spoke a visible floor, or a
      // count of 2 against a peak of 49 renders as three pixels and disappears
      var len = total ? Math.max(5, (total / max) * (r1 - r0)) : 0;
      var split = total ? (them[h] / total) * len : 0;
      var tip = "<b>" + A.formatClock(h, 0) + "</b><br>" +
        esc(S.payload.participants.them) + " " + nf(them[h]) + "<br>" +
        esc(S.payload.participants.me) + " " + nf(me[h]) + "<br>total " + nf(total);
      // a faint full-length track completes the dial and widens the hit area
      spokes += '<path d="' + sector(a0, a1, r0, r1) + '" class="dv-g-track" data-tip="' + tip + '"/>';
      if (split > 0.5) {
        spokes += '<path d="' + sector(a0, a1, r0, r0 + split) +
          '" class="dv-g-ring-them" pointer-events="none"/>';
      }
      if (len - split > 0.5) {
        spokes += '<path d="' + sector(a0, a1, r0 + split + (split ? 1 : 0), r0 + len) +
          '" class="dv-g-ring-me" pointer-events="none"/>';
      }
    }

    var labels = "";
    [0, 3, 6, 9, 12, 15, 18, 21].forEach(function (h) {
      var p = pt(h * wedge + wedge / 2, r1 + 16);
      labels += '<text x="' + p[0] + '" y="' + p[1] + '" class="dv-g-axis" ' +
        'text-anchor="middle" dominant-baseline="middle">' + (h === 0 ? "12a" : h === 12 ? "12p" :
        h < 12 ? h + "a" : (h - 12) + "p") + "</text>";
    });

    var peak = S.stats.temporal.peaks;
    return '<svg class="dv-clock" viewBox="0 0 ' + size + " " + size + '" role="img" ' +
      'aria-label="Messages by hour of day, split between the two speakers">' +
      '<circle cx="' + c + '" cy="' + c + '" r="' + r0 + '" class="dv-g-dial"/>' +
      spokes + labels +
      '<text x="' + c + '" y="' + (c - 6) + '" class="dv-clock__big" text-anchor="middle">' +
      esc(peak.hourLabel.replace(":00 ", "")) + "</text>" +
      '<text x="' + c + '" y="' + (c + 13) + '" class="dv-clock__sub" text-anchor="middle">busiest</text>' +
      "</svg>";
  }

  /* ========================================================================
     panels
     ======================================================================== */

  function switchPanel(id) {
    S.panel = id;
    $$(".dv-panel").forEach(function (p) { p.classList.toggle("is-on", p.id === "dv-panel-" + id); });
    $$(".dv-dock button").forEach(function (b) {
      b.setAttribute("aria-selected", String(b.dataset.panel === id));
    });
    if (id === "chronicle") paint();
  }
  DV.switchPanel = switchPanel;

  function card(title, sub, bodyHtml, headExtra) {
    return '<section class="dv-card dv-card--spot"><div class="dv-card__head"><div>' +
      '<h2 class="dv-card__title">' + esc(title) + '</h2>' +
      '<p class="dv-card__sub">' + esc(sub) + "</p></div>" +
      (headExtra || "") + "</div>" + bodyHtml + "</section>";
  }

  function seg(name, options, active) {
    return '<div class="dv-seg" role="tablist" data-seg="' + name + '">' + options.map(function (o) {
      return '<button role="tab" data-v="' + o[0] + '" aria-selected="' + (o[0] === active) + '">' +
        esc(o[1]) + "</button>";
    }).join("") + "</div>";
  }

  /* ---- cadence panel --------------------------------------------------- */

  function renderCadence() {
    var st = S.stats, p = S.payload, v = st.volume, c = st.cadence, t = st.temporal;
    var them = esc(p.participants.them), me = esc(p.participants.me);

    var tiles =
      tile("Total messages", v.totals.all.messages, "", splitBar(v.totals.them.messages, v.totals.me.messages) +
        splitLabels(v.totals.them.messages, v.totals.me.messages)) +
      tile("Active days", v.span.activeDays, "of " + nf(v.span.calendarDays),
        '<p class="dv-tile__note">' + v.span.consistency + "% of days had a message · " +
        v.span.perActiveDay + " msgs per active day</p>") +
      tile("Longest streak", v.streaks.longest.days, "days",
        '<p class="dv-tile__note">' + esc(v.streaks.longest.start || "") + " → " +
        esc(v.streaks.longest.end || "") + "</p>") +
      tile("Words written", v.totals.all.words, "",
        '<p class="dv-tile__note">' + v.totals.them.avgWords + " vs " + v.totals.me.avgWords +
        " words per message</p>");

    var initRows = [
      ["First message of the day", c.firstOfDay],
      ["After 3h of silence", c.byGap["3h"]],
      ["After 6h of silence", c.byGap["6h"]],
      ["After 12h of silence", c.byGap["12h"]],
      ["After 24h of silence", c.byGap["24h"]]
    ].map(function (r) {
      var o = r[1];
      return '<div><div class="dv-rowstat__top"><b>' + esc(r[0]) + "</b><span>" + nf(o.all) + "×</span></div>" +
        splitBar(o.them, o.me) + splitLabels(o.them, o.me) + "</div>";
    }).join("");

    var reply = '<div class="dv-table-wrap"><table class="dv-table"><caption class="dv-sr">Reply speed</caption>' +
      "<thead><tr><th>Measure</th><th>" + them + "</th><th>" + me + "</th></tr></thead><tbody>" +
      row3("Median reply", c.reply.them.medianHuman, c.reply.me.medianHuman) +
      row3("Mean reply", c.reply.them.avgHuman, c.reply.me.avgHuman) +
      row3("90th percentile", c.reply.them.p90Human, c.reply.me.p90Human) +
      row3("Replies under a minute", c.reply.them.underMinutePct + "%", c.reply.me.underMinutePct + "%") +
      row3("Runs of 3+ messages", nf(c.bursts.threePlus.them), nf(c.bursts.threePlus.me)) +
      row3("Longest unbroken run", nf(c.bursts.longestRun.them), nf(c.bursts.longestRun.me)) +
      "</tbody></table></div>";

    var silences = c.silences.length
      ? '<div class="dv-table-wrap"><table class="dv-table"><thead><tr><th>Gap</th><th>Broken by</th>' +
        "<th>When</th><th>Opening line</th></tr></thead><tbody>" +
        c.silences.map(function (s) {
          return '<tr data-jump="' + s.index + '"><td class="dv-table__key">' + esc(s.human) + "</td><td>" +
            esc(s.side === "me" ? p.participants.me : p.participants.them) +
            '</td><td style="white-space:nowrap;font-variant-numeric:tabular-nums">' + esc(s.date) +
            '</td><td style="white-space:normal">' + esc(s.opening) + "</td></tr>";
        }).join("") + "</tbody></table></div>"
      : '<p class="dv-empty">No silence longer than a day.</p>';

    var volumeHead = '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">' +
      seg("volume", [["monthly", "Monthly"], ["yearly", "Yearly"], ["weekly", "Weekly"]], "monthly") +
      '<button class="dv-btn dv-btn--sm" id="dv-volume-table" aria-pressed="false">Table</button></div>';

    $("#dv-panel-cadence .dv-panel__inner").innerHTML =
      '<div class="dv-tiles">' + tiles + "</div>" +
      '<div class="dv-two">' +
      card("Who texted first", "Initiations across five definitions of a fresh start",
        legend() + '<div class="dv-rows-stat">' + initRows + "</div>") +
      card("Reply speed and bursts", "Turn-taking latency, counting replies sent within " + c.replyWindowHours + "h", reply) +
      "</div>" +
      card("Longest silences, and who broke them",
        "Every gap of a day or more, newest first, with the message that ended it", silences) +
      card("Volume over time", "Each band is one speaker; the upper edge is the total",
        legend() + '<div id="dv-volume-chart"></div><div id="dv-volume" hidden></div>', volumeHead);

    renderVolume("monthly");
    bindSeg("#dv-panel-cadence", "volume", renderVolume);
    on("#dv-volume-table", "click", function () {
      var showing = $("#dv-volume").hidden;
      $("#dv-volume").hidden = !showing;
      $("#dv-volume-chart").hidden = showing;
      this.setAttribute("aria-pressed", String(showing));
    });
  }

  function tile(label, value, unit, extra) {
    return '<div class="dv-card dv-card--spot dv-tile"><div class="dv-tile__label">' + esc(label) + "</div>" +
      '<div class="dv-tile__value"><span class="dv-num" data-count="' + value + '">0</span>' +
      (unit ? " <small>" + esc(unit) + "</small>" : "") + "</div>" + (extra || "") + "</div>";
  }

  function row3(a, b, c) {
    return "<tr><td>" + esc(a) + "</td><td>" + esc(b) + "</td><td>" + esc(c) + "</td></tr>";
  }

  function renderVolume(gran) {
    var v = S.stats.volume;
    var ordered = gran === "yearly" ? v.yearly : gran === "weekly" ? v.weekly : v.monthly;
    var chart = $("#dv-volume-chart");
    if (chart) chart.innerHTML = streamChart(ordered);
    var list = ordered.slice().reverse();
    var max = Math.max(1, Math.max.apply(null, list.map(function (x) { return x.all; })));
    var p = S.payload;
    var html = '<div class="dv-table-wrap"><table class="dv-table"><thead><tr><th>Period</th><th>Total</th>' +
      "<th>" + esc(p.participants.them) + "</th><th>" + esc(p.participants.me) + "</th><th>Words</th>" +
      "<th>Share</th></tr></thead><tbody>" +
      list.map(function (x) {
        return "<tr" + (x.key.indexOf("-") > 0 && gran === "monthly" ? ' data-month="' + x.key + '"' : "") + ">" +
          '<td class="dv-table__key">' + esc(x.label) + "</td><td><b>" + nf(x.all) + "</b></td><td>" +
          nf(x.them) + "</td><td>" + nf(x.me) + "</td><td>" + nf(x.words) + '</td><td style="width:140px">' +
          '<div class="dv-split" style="width:' + Math.max(8, (x.all / max) * 100).toFixed(0) + '%">' +
          '<i style="width:' + pct(x.them, x.all) + '%"></i><i style="width:' + pct(x.me, x.all) + '%"></i>' +
          "</div></td></tr>";
      }).join("") + "</tbody></table></div>";
    $("#dv-volume").innerHTML = html;
  }

  /* ---- rhythms panel --------------------------------------------------- */

  function renderRhythms() {
    var st = S.stats, t = st.temporal;
    var head = seg("circ", [["all", "Both"], ["them", esc(S.payload.participants.them)], ["me", esc(S.payload.participants.me)]], "all");
    var topicHead = seg("topic", [["monthly", "By month"], ["hourly", "By hour"], ["weekday", "By weekday"]], "monthly");

    $("#dv-panel-rhythms .dv-panel__inner").innerHTML =
      card("When you talk", "Messages by weekday and hour of day — darker means busier",
        '<div id="dv-circ" class="dv-table-wrap"></div>' + rampKey("a"), head) +
      card("What you talk about", "Topic intensity; each row is a theme, each column a slice of time",
        '<div id="dv-topics" class="dv-table-wrap"></div>' + rampKey("b"),
        '<div style="display:flex;gap:8px;align-items:center">' +
        '<button class="dv-btn dv-btn--sm" id="dv-edit-topics">Edit topics</button>' + topicHead + "</div>") +
      card("Every day at a glance", "One square per calendar day across the whole archive",
        '<div class="dv-table-wrap" id="dv-cal"></div>' + rampKey("a")) +
      '<div class="dv-two">' +
      card("Peak days", "The busiest single days in the archive", '<div id="dv-peaks"></div>') +
      card("The shape of a day", "Every hour of the clock, split between both sides",
        legend() + '<div id="dv-clock"></div><div id="dv-rhythm-sum"></div>') +
      "</div>";

    renderCircadian("all");
    renderTopics("monthly");
    renderCalendar();
    renderPeaks();
    renderRhythmSummary();
    bindSeg("#dv-panel-rhythms", "circ", renderCircadian);
    bindSeg("#dv-panel-rhythms", "topic", renderTopics);
  }

  function rampKey(ramp) {
    var cells = "";
    for (var i = 0; i <= 7; i++) cells += '<i style="background:var(--seq-' + ramp + "-" + i + ')"></i>';
    return '<div class="dv-ramp" style="margin-top:12px"><span>fewer</span>' + cells + "<span>more</span></div>";
  }

  function renderCircadian(which) {
    var t = S.stats.temporal, grid = t.grid[which] || t.grid.all;
    var max = 1;
    grid.forEach(function (r) { r.forEach(function (v) { if (v > max) max = v; }); });
    var head = "<tr><th class='dv-matrix__rowh'>Day</th>";
    for (var h = 0; h < 24; h++) head += "<th>" + h + "</th>";
    head += "</tr>";
    var body = grid.map(function (r, i) {
      return "<tr><th class='dv-matrix__rowh'>" + t.dayNames[i].slice(0, 3) + "</th>" + r.map(function (v, h) {
        return heatCell(v, max, "a",
          "<b>" + t.dayNames[i] + " " + A.formatClock(h, 0) + "</b><br>" + nf(v) + " messages");
      }).join("") + "</tr>";
    }).join("");
    $("#dv-circ").innerHTML = '<table class="dv-table dv-matrix"><thead>' + head + "</thead><tbody>" + body + "</tbody></table>";
  }

  function renderTopics(mode) {
    var tp = S.stats.topics;
    if (!tp.list.length) { $("#dv-topics").innerHTML = '<p class="dv-empty">No topics matched.</p>'; return; }
    var cols, headers;
    if (mode === "hourly") {
      cols = function (t) { return t.hourly; };
      headers = Array.from({ length: 24 }, function (_, h) { return String(h); });
    } else if (mode === "weekday") {
      cols = function (t) { return t.weekday; };
      headers = S.stats.temporal.dayNames.map(function (d) { return d.slice(0, 3); });
    } else {
      cols = function (t) { return t.monthly; };
      headers = tp.months.map(function (m) { return m.label; });
    }
    var max = 1;
    tp.list.forEach(function (t) { cols(t).forEach(function (v) { if (v > max) max = v; }); });

    var head = "<tr><th class='dv-matrix__rowh'>Topic</th><th>Split</th>" +
      headers.map(function (h) { return "<th>" + esc(h) + "</th>"; }).join("") + "</tr>";
    var body = tp.list.map(function (t) {
      return "<tr><th class='dv-matrix__rowh'>" + esc(t.topic) + " <small>(" + nf(t.all) + ")</small></th>" +
        '<td class="dv-matrix__split">' + splitBar(t.them, t.me) + "</td>" +
        cols(t).map(function (v, i) {
          return heatCell(v, max, "b",
            "<b>" + esc(t.topic) + "</b><br>" + esc(headers[i]) + " · " + nf(v) + " messages");
        }).join("") + "</tr>";
    }).join("");
    $("#dv-topics").innerHTML = legend() +
      '<table class="dv-table dv-matrix"><thead>' + head + "</thead><tbody>" + body + "</tbody></table>";
  }

  function renderCalendar() {
    var daily = S.stats.volume.daily;
    var keys = Array.from(daily.keys()).sort();
    if (!keys.length) return;
    var max = 1;
    daily.forEach(function (v) { if (v.all > max) max = v.all; });

    var start = new Date(keys[0] + "T00:00:00Z");
    start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
    var end = new Date(keys[keys.length - 1] + "T00:00:00Z");
    var html = '<div class="dv-cal">';
    for (var d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      var iso = d.toISOString().slice(0, 10);
      var rec = daily.get(iso);
      var v = rec ? rec.all : 0;
      html += '<i class="dv-cal__d" style="background:' + rampStep(v, max, "a") +
        '" data-tip="<b>' + iso + "</b><br>" + nf(v) + ' messages" data-date="' + iso + '"></i>';
    }
    $("#dv-cal").innerHTML = html + "</div>";
  }

  function renderPeaks() {
    var v = S.stats.volume, p = S.payload;
    $("#dv-peaks").innerHTML = legend() + '<div class="dv-table-wrap"><table class="dv-table"><thead><tr>' +
      "<th>Date</th><th>Total</th><th>" + esc(p.participants.them) + "</th><th>" + esc(p.participants.me) +
      "</th><th>Share</th></tr></thead><tbody>" +
      v.topDays.map(function (d) {
        return '<tr data-date="' + d.iso + '"><td class="dv-table__key">' + esc(d.label) + "</td><td><b>" +
          nf(d.all) + "</b></td><td>" + nf(d.them) + "</td><td>" + nf(d.me) + '</td><td style="width:110px">' +
          splitBar(d.them, d.me) + "</td></tr>";
      }).join("") + "</tbody></table></div>";
  }

  function renderRhythmSummary() {
    var t = S.stats.temporal, v = S.stats.volume;
    var them = new Array(24).fill(0), me = new Array(24).fill(0);
    for (var d = 0; d < 7; d++) {
      for (var h = 0; h < 24; h++) { them[h] += t.grid.them[d][h]; me[h] += t.grid.me[d][h]; }
    }
    var clock = $("#dv-clock");
    if (clock) clock.innerHTML = radialClock(them, me);

    var facts = [
      ["Busiest day", t.peaks.weekdayName],
      ["11pm – 5am", t.peaks.lateNightPct + "%"],
      ["5am – 11am", t.peaks.morningPct + "%"],
      ["Sessions", nf(t.sessions.length)]
    ];
    $("#dv-rhythm-sum").innerHTML = '<div class="dv-factrow">' + facts.map(function (f) {
      return "<div><dt>" + esc(f[0]) + "</dt><dd>" + esc(f[1]) + "</dd></div>";
    }).join("") + "</div>" +
      '<p class="dv-card__sub" style="margin:14px 0 0">' + esc(v.span.first) +
      " — " + esc(v.span.last) + "</p>";
  }

  /* ---- lexicon panel ---------------------------------------------------- */

  function renderLexicon() {
    var lx = S.stats.lexical, p = S.payload;
    var chips = lx.topWords.slice(0, 40).map(function (w) {
      return '<button class="dv-chip" data-word="' + esc(w.word) + '" data-tip="' + esc(p.participants.them) +
        " " + w.them + " · " + esc(p.participants.me) + " " + w.me + '"><span>' + esc(w.word) +
        "</span><em>" + nf(w.count) + "</em></button>";
    }).join("");

    var emoji = lx.emoji.length
      ? lx.emoji.map(function (e) {
          return '<button class="dv-chip" data-word="' + esc(e.emoji) + '"><span style="font-size:1.2em">' +
            esc(e.emoji) + "</span><em>" + nf(e.count) + "</em></button>";
        }).join("")
      : '<p class="dv-empty">No emoji in this archive.</p>';

    $("#dv-panel-lexicon .dv-panel__inner").innerHTML =
      card("Most used words", "Stopwords removed, 3 letters and up — click a word to find it in the chronicle",
        '<div class="dv-chips">' + chips + "</div>") +
      '<div class="dv-two">' +
      card("Signature words — " + p.participants.them, "Log-odds z-score against the other side; higher means more distinctive",
        sigTable(lx.signature.them)) +
      card("Signature words — " + p.participants.me, "Log-odds z-score against the other side; higher means more distinctive",
        sigTable(lx.signature.me)) +
      "</div>" +
      '<div class="dv-two">' +
      card("Emoji", nf(lx.emojiTotal) + " used in total", '<div class="dv-chips">' + emoji + "</div>") +
      card("Common pairs", "The two-word phrases that recur most", barList(lx.phrases, "phrase")) +
      "</div>" +
      card("Vocabulary", "Distinct words used by each side",
        '<div class="dv-table-wrap"><table class="dv-table"><tbody>' +
        "<tr><td>Across the archive</td><td class='dv-table__key'>" + nf(lx.vocabulary.all) + "</td></tr>" +
        "<tr><td>" + esc(p.participants.them) + "</td><td class='dv-table__key'>" + nf(lx.vocabulary.them) + "</td></tr>" +
        "<tr><td>" + esc(p.participants.me) + "</td><td class='dv-table__key'>" + nf(lx.vocabulary.me) + "</td></tr>" +
        "</tbody></table></div>");
  }

  function sigTable(list) {
    if (!list.length) return '<p class="dv-empty">Not enough text yet.</p>';
    return '<div class="dv-table-wrap"><table class="dv-table"><thead><tr><th>Word</th><th>Used</th>' +
      "<th>Other side</th><th>Strength</th></tr></thead><tbody>" +
      list.map(function (w) {
        return '<tr data-word="' + esc(w.word) + '"><td class="dv-table__key">' + esc(w.word) + "</td><td>" +
          nf(w.count) + "</td><td>" + nf(w.other) + "</td><td>" + w.z.toFixed(1) + "</td></tr>";
      }).join("") + "</tbody></table></div>";
  }

  function barList(items, key) {
    if (!items.length) return '<p class="dv-empty">Nothing here yet.</p>';
    var max = items[0].count;
    return '<div class="dv-bars">' + items.slice(0, 14).map(function (it) {
      return '<div class="dv-bar__row"><span class="dv-bar__label">' + esc(it[key]) + "</span>" +
        '<span class="dv-bar__track"><span class="dv-bar__fill" style="width:' +
        Math.max(3, (it.count / max) * 100).toFixed(1) + '%"></span></span>' +
        '<span class="dv-bar__val">' + nf(it.count) + "</span></div>";
    }).join("") + "</div>";
  }

  /* ---- sources panel ---------------------------------------------------- */

  function renderSources() {
    var p = S.payload, t = S.stats.temporal;
    var plats = PLAT.filter(function (k) { return t.platforms[k]; }).map(function (k) {
      return '<span class="dv-tag dv-tag--' + k + '">' + PLAT_NAME[k] + " · " + nf(t.platforms[k]) + "</span>";
    }).join(" ");

    var senders = Object.keys(p.participants.senderCounts || {}).map(function (s) {
      var mine = (p.participants.myRaw || []).indexOf(s.toLowerCase()) !== -1;
      return "<tr><td class='dv-table__key'>" + esc(s) + "</td><td>" + nf(p.participants.senderCounts[s]) +
        "</td><td>" + (mine ? esc(p.participants.me) : esc(p.participants.them)) + "</td></tr>";
    }).join("");

    $("#dv-panel-sources .dv-panel__inner").innerHTML =
      card("Platforms merged", "Unique messages kept per app after deduplication",
        '<div class="dv-chips">' + (plats || "—") + "</div>") +
      card("Files ingested", "Overlapping backups are reconciled by content, not filename",
        '<div class="dv-table-wrap"><table class="dv-table"><thead><tr><th>File</th><th>Parsed</th>' +
        "<th>Kept</th><th>Duplicates</th><th>Notes</th></tr></thead><tbody>" +
        (p.bundles || []).map(function (b) {
          var note = b.error ? "⚠ " + esc(b.error)
            : (b.order ? b.order + " dates" : "") + (b.skipped ? " · " + b.skipped + " notices skipped" : "");
          return "<tr><td class='dv-table__key'>" + esc(b.file) + "</td><td>" + nf(b.parsed) + "</td><td>" +
            nf(b.added) + "</td><td>" + nf(b.dups) + '</td><td style="white-space:normal">' + note + "</td></tr>";
        }).join("") + "</tbody></table></div>") +
      card("Sender names found", "Every raw display name, and the side it was mapped to",
        '<div class="dv-table-wrap"><table class="dv-table"><thead><tr><th>Raw name</th><th>Messages</th>' +
        "<th>Mapped to</th></tr></thead><tbody>" + senders + "</tbody></table></div>") +
      card("About this archive", "Provenance",
        '<div class="dv-table-wrap"><table class="dv-table"><tbody>' +
        "<tr><td>Compiled</td><td>" + esc(new Date(p.meta.generated).toLocaleString()) + "</td></tr>" +
        "<tr><td>Built by</td><td>" + esc(p.meta.source === "cli" ? "des_vu.py command line" : "browser") + "</td></tr>" +
        "<tr><td>Version</td><td>" + esc(p.meta.version) + "</td></tr>" +
        "<tr><td>Messages</td><td>" + nf(p.msgs.length) + "</td></tr>" +
        "</tbody></table></div>");
  }

  /* ========================================================================
     wiring
     ======================================================================== */

  function bindSeg(scope, name, handler) {
    var box = $('[data-seg="' + name + '"]', $(scope));
    if (!box) return;
    box.addEventListener("click", function (e) {
      var b = e.target.closest("button");
      if (!b) return;
      $$("button", box).forEach(function (x) { x.setAttribute("aria-selected", String(x === b)); });
      handler(b.dataset.v);
    });
  }

  function renderAll() {
    renderCadence();
    renderRhythms();
    renderLexicon();
    renderSources();
    buildRows();
    $$(".dv-num[data-count]").forEach(function (node) { countUp(node, +node.dataset.count); });
  }
  DV.renderAll = renderAll;

  function analysisOptions() {
    return { gapHours: S.gapHours, swap: S.swap, topics: S.topics || undefined };
  }

  function recompute(opts, label) {
    Object.assign(S, opts || {});
    showLoading(label || "Recomputing…");
    return A.runAsync(S.payload, analysisOptions(), setLoading).then(function (stats) {
      S.stats = stats;
      S.measured.clear();
      renderAll();
      hideLoading();
    });
  }
  DV.recompute = recompute;

  function topicsToText(t) {
    return Object.keys(t).map(function (k) { return k + ": " + t[k].join(", "); }).join("\n");
  }
  function textToTopics(text) {
    var out = {};
    text.split(/\n+/).forEach(function (line) {
      var at = line.indexOf(":");
      if (at < 1) return;
      var name = line.slice(0, at).trim();
      var words = line.slice(at + 1).split(",").map(function (w) { return w.trim(); }).filter(Boolean);
      if (name && words.length) out[name] = words;
    });
    return out;
  }
  function loadTopics() {
    try {
      var raw = localStorage.getItem("desvu.topics");
      if (raw) { var t = JSON.parse(raw); if (t && Object.keys(t).length) return t; }
    } catch (e) {}
    return null;
  }

  /* ------------------------------------------------------------- exports -- */

  function download(name, text, mime) {
    var blob = new Blob([text], { type: mime || "text/plain;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var a = el("a", { href: url, download: name });
    doc.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }
  DV.download = download;

  function exportCsv() {
    var p = S.payload, st = S.stats;
    var out = ["timestamp,date,time,platform,side,sender,is_media,text"];
    for (var i = 0; i < p.msgs.length; i++) {
      var m = p.msgs[i], d = st.view.date(i);
      out.push([
        d.iso + "T" + String(st.view.hours[i]).padStart(2, "0") + ":" +
          String(st.view.mins[i]).padStart(2, "0"),
        d.dateShort, st.view.time(i), PLAT[m[3]],
        st.view.side[i] === SIDE_ME ? "me" : "them",
        q(p.names[m[2]]), (m[4] & F_MEDIA) ? "1" : "0", q(m[5])
      ].join(","));
    }
    download("des-vu-messages.csv", out.join("\n"), "text/csv;charset=utf-8");
    function q(s) { return '"' + String(s == null ? "" : s).replace(/"/g, '""') + '"'; }
  }
  DV.exportCsv = exportCsv;

  DV.exportJson = function () {
    download("des-vu-payload.json", JSON.stringify(S.payload), "application/json");
  };

  /* ---------------------------------------------------------------- boot -- */

  function bindChrome() {
    var vp = $("#dv-viewport");
    if (vp) {
      vp.addEventListener("scroll", function () {
        if (S.raf) return;
        S.raf = true;
        requestAnimationFrame(function () { S.raf = false; paint(); });
      }, { passive: true });
    }

    var search = $("#dv-search");
    if (search) {
      var timer = null;
      search.addEventListener("input", function (e) {
        clearTimeout(timer);
        var val = e.target.value;
        timer = setTimeout(function () {
          S.query = val.trim().toLowerCase();
          S.hitAt = S.query ? 0 : -1;
          if (vp) vp.scrollTop = 0;
          buildRows();
          if (S.query && S.hits.length) scrollToRow(S.hits[0], "center");
        }, 160);
      });
    }

    on("#dv-hit-prev", "click", function () { stepHit(-1); });
    on("#dv-hit-next", "click", function () { stepHit(1); });

    on("#dv-mode", "change", function (e) { S.mode = e.target.value; if (vp) vp.scrollTop = 0; buildRows(); });
    on("#dv-plat", "change", function (e) { S.platform = e.target.value; if (vp) vp.scrollTop = 0; buildRows(); });
    on("#dv-month", "change", function (e) { if (e.target.value) DV.jumpToMonth(e.target.value); });

    on("#dv-swap", "click", function () {
      S.swap = !S.swap;
      var p = S.payload.participants, tmp = p.them; p.them = p.me; p.me = tmp;
      recompute(null, "Swapping sides…").then(function () {
        toast("Sides swapped — " + p.them + " is now on the left.");
      });
    });

    on("#dv-gap", "change", function (e) {
      S.gapHours = +e.target.value;
      recompute(null, "Recomputing sessions…").then(function () {
        toast("Session gap set to " + S.gapHours + " hours. Reply speed is unaffected.");
      });
    });

    on("#dv-theme", "click", function () {
      var cur = doc.documentElement.getAttribute("data-theme");
      var next = cur === "light" ? "dark" : cur === "dark" ? "light" : "light";
      doc.documentElement.setAttribute("data-theme", next);
      try { localStorage.setItem("desvu.theme", next); } catch (e) {}
    });

    on("#dv-topics-cancel", "click", function () { $("#dv-topics-modal").close(); });
    on("#dv-topics-reset", "click", function () {
      $("#dv-topics-text").value = topicsToText(A.TOPICS);
    });
    on("#dv-topics-save", "click", function () {
      var t = textToTopics($("#dv-topics-text").value);
      if (!Object.keys(t).length) { toast("Add at least one topic line."); return; }
      S.topics = t;
      try { localStorage.setItem("desvu.topics", JSON.stringify(t)); } catch (e) {}
      $("#dv-topics-modal").close();
      recompute(null, "Recomputing topics…").then(function () {
        switchPanel("rhythms");
        toast(Object.keys(t).length + " topics saved for this browser.");
      });
    });

    on("#dv-export-json", "click", DV.exportJson);
    on("#dv-export-csv", "click", exportCsv);
    on("#dv-help", "click", function () { var d = $("#dv-help-modal"); if (d) d.showModal(); });
    on("#dv-help-close", "click", function () { var d = $("#dv-help-modal"); if (d) d.close(); });

    $$(".dv-dock button").forEach(function (b) {
      b.addEventListener("click", function () { switchPanel(b.dataset.panel); });
    });

    // delegated interactions across every panel
    doc.addEventListener("click", function (e) {
      var t = e.target;
      if (t.closest && t.closest("#dv-edit-topics")) {
        var ta = $("#dv-topics-text");
        ta.value = topicsToText(S.topics || A.TOPICS);
        $("#dv-topics-modal").showModal();
        ta.scrollTop = 0;
        return;
      }
      var session = t.closest && t.closest("[data-sid]");
      if (session) {
        var id = +session.dataset.sid;
        S.collapsed.has(id) ? S.collapsed.delete(id) : S.collapsed.add(id);
        buildRows();
        return;
      }
      var more = t.closest && t.closest("[data-more]");
      if (more) {
        var mi = +more.dataset.more;
        S.expanded.has(mi) ? S.expanded.delete(mi) : S.expanded.add(mi);
        S.measured.delete("m" + mi); S.measured.delete("m" + mi + "g");
        S.measured.delete("m" + mi + "c"); S.measured.delete("m" + mi + "gc");
        buildRows();
        return;
      }
      var raw = t.closest && t.closest("[data-raw]");
      if (raw) {
        var ri = +raw.dataset.raw;
        S.rawCaption.has(ri) ? S.rawCaption.delete(ri) : S.rawCaption.add(ri);
        S.measured.delete("m" + ri); S.measured.delete("m" + ri + "g");
        S.measured.delete("m" + ri + "c"); S.measured.delete("m" + ri + "gc");
        buildRows();
        return;
      }
      var word = t.closest && t.closest("[data-word]");
      if (word) { DV.searchFor(word.dataset.word); return; }
      var month = t.closest && t.closest("[data-month]");
      if (month) { DV.jumpToMonth(month.dataset.month); return; }
      var date = t.closest && t.closest("[data-date]");
      if (date) { DV.jumpToDate(date.dataset.date); return; }
      var jump = t.closest && t.closest("[data-jump]");
      if (jump) { DV.jumpToIndex(+jump.dataset.jump); }
    });

    doc.addEventListener("keydown", function (e) {
      if (e.target.matches && e.target.matches("input, textarea, select")) {
        if (e.key === "Escape") { e.target.blur(); }
        if (e.key === "Enter" && e.target.id === "dv-search") { e.preventDefault(); stepHit(e.shiftKey ? -1 : 1); }
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      var vp2 = $("#dv-viewport");
      switch (e.key) {
        case "/": e.preventDefault(); switchPanel("chronicle"); $("#dv-search").focus(); break;
        case "n": stepHit(1); break;
        case "N": stepHit(-1); break;
        case "j": if (vp2) { vp2.scrollTop += 120; paint(); } break;
        case "k": if (vp2) { vp2.scrollTop -= 120; paint(); } break;
        case "g": if (vp2) { vp2.scrollTop = 0; paint(); } break;
        case "G": if (vp2) { vp2.scrollTop = S.total; paint(); } break;
        case "?": var d = $("#dv-help-modal"); if (d) d.showModal(); break;
        case "1": switchPanel("chronicle"); break;
        case "2": switchPanel("cadence"); break;
        case "3": switchPanel("rhythms"); break;
        case "4": switchPanel("lexicon"); break;
        case "5": switchPanel("sources"); break;
      }
    });
  }

  function on(sel, evt, fn) {
    var node = $(sel);
    if (node) node.addEventListener(evt, fn);
  }

  /* ---------------------------------------------------------------- shell -- */
  /* Defined once here so the compiled archive and the web app cannot drift. */

  var SHELL = [
    '<div class="dv-app" id="dv-app">',
    '  <header class="dv-top">',
    '    <div class="dv-top__brand">',
    '      <span class="dv-wordmark">dés vu</span>',
    '      <span class="dv-top__meta" id="dv-meta"></span>',
    "    </div>",
    '    <nav class="dv-dock" role="tablist" aria-label="Views">',
    '      <button role="tab" data-panel="chronicle" aria-selected="true"><span class="dv-dock__glyph" aria-hidden="true">✦</span>Chronicle</button>',
    '      <button role="tab" data-panel="cadence" aria-selected="false"><span class="dv-dock__glyph" aria-hidden="true">◈</span>Cadence</button>',
    '      <button role="tab" data-panel="rhythms" aria-selected="false"><span class="dv-dock__glyph" aria-hidden="true">❖</span>Rhythms</button>',
    '      <button role="tab" data-panel="lexicon" aria-selected="false"><span class="dv-dock__glyph" aria-hidden="true">◇</span>Lexicon</button>',
    '      <button role="tab" data-panel="sources" aria-selected="false"><span class="dv-dock__glyph" aria-hidden="true">▤</span>Sources</button>',
    "    </nav>",
    '    <div class="dv-top__spacer"></div>',
    '    <div class="dv-top__tools">',
    '      <select class="dv-select" id="dv-gap" aria-label="Session gap">',
    '        <option value="3">3h gap</option><option value="6">6h gap</option>',
    '        <option value="12">12h gap</option><option value="24">24h gap</option>',
    "      </select>",
    '      <button class="dv-btn dv-btn--sm" id="dv-swap" title="Swap which side is which">⇄</button>',
    '      <button class="dv-btn dv-btn--sm" id="dv-theme" title="Toggle light and dark">◐</button>',
    '      <button class="dv-btn dv-btn--sm" id="dv-help" title="Keyboard shortcuts">?</button>',
    "    </div>",
    "  </header>",
    '  <main class="dv-main">',
    '    <section class="dv-panel" id="dv-panel-chronicle" role="tabpanel" aria-label="Chronicle">',
    '      <div class="dv-reader-bar">',
    '        <div class="dv-reader-bar__search">',
    '          <input type="search" class="dv-input" id="dv-search" placeholder="Search messages, names, dates…" aria-label="Search messages">',
    '          <span class="dv-searchnav"><button id="dv-hit-prev" aria-label="Previous match">▲</button>',
    '            <span id="dv-hitpos"></span><button id="dv-hit-next" aria-label="Next match">▼</button></span>',
    "        </div>",
    '        <select class="dv-select" id="dv-mode" aria-label="Reading mode">',
    '          <option value="sessions">Session tree</option>',
    '          <option value="chronological">Plain chronology</option>',
    "        </select>",
    '        <select class="dv-select" id="dv-plat" aria-label="Platform filter">',
    '          <option value="all">All platforms</option><option value="wp">WhatsApp</option>',
    '          <option value="ig">Instagram</option><option value="tg">Telegram</option>',
    "        </select>",
    '        <select class="dv-select" id="dv-month" aria-label="Jump to month"><option value="">Jump to month…</option></select>',
    '        <button class="dv-btn dv-btn--sm" id="dv-export-csv">CSV</button>',
    '        <button class="dv-btn dv-btn--sm" id="dv-export-json">JSON</button>',
    '        <span class="dv-eyebrow" id="dv-count"></span>',
    "      </div>",
    '      <div class="dv-viewport dv-scroll" id="dv-viewport">',
    '        <div class="dv-sticky-date" id="dv-sticky"></div>',
    '        <div class="dv-spacer" id="dv-spacer"><div class="dv-rows" id="dv-rows"></div></div>',
    "      </div>",
    "    </section>",
    '    <section class="dv-panel dv-scroll" id="dv-panel-cadence" role="tabpanel" aria-label="Cadence"><div class="dv-panel__inner"></div></section>',
    '    <section class="dv-panel dv-scroll" id="dv-panel-rhythms" role="tabpanel" aria-label="Rhythms"><div class="dv-panel__inner"></div></section>',
    '    <section class="dv-panel dv-scroll" id="dv-panel-lexicon" role="tabpanel" aria-label="Lexicon"><div class="dv-panel__inner"></div></section>',
    '    <section class="dv-panel dv-scroll" id="dv-panel-sources" role="tabpanel" aria-label="Sources"><div class="dv-panel__inner"></div></section>',
    "  </main>",
    "</div>",
    '<dialog class="dv-modal" id="dv-help-modal">',
    '  <div class="dv-modal__body"><h2>Keyboard</h2><div class="dv-keys">',
    "    <div><span>Search</span><kbd>/</kbd></div>",
    "    <div><span>Next / previous match</span><kbd>n</kbd> <kbd>N</kbd></div>",
    "    <div><span>Scroll down / up</span><kbd>j</kbd> <kbd>k</kbd></div>",
    "    <div><span>Jump to start / end</span><kbd>g</kbd> <kbd>G</kbd></div>",
    "    <div><span>Switch view</span><kbd>1</kbd>–<kbd>5</kbd></div>",
    "    <div><span>This dialog</span><kbd>?</kbd></div>",
    "  </div></div>",
    '  <div class="dv-modal__foot"><button class="dv-btn" id="dv-help-close">Close</button></div>',
    "</dialog>"
  ].join("\n");

  SHELL += [
    '<div class="dv-loading" id="dv-loading" role="status" aria-live="polite">',
    '  <div class="dv-loading__box">',
    '    <span class="dv-wordmark" style="font-size:var(--step-2)">dés vu</span>',
    '    <p id="dv-loading-label">Reading the archive…</p>',
    '    <div class="dv-progress"><i id="dv-loading-bar"></i></div>',
    "  </div>",
    "</div>",
    '<dialog class="dv-modal" id="dv-topics-modal">',
    '  <div class="dv-modal__body">',
    "    <h2>Topics</h2>",
    '    <p style="color:var(--text-2);font-size:var(--step--1);margin-bottom:12px">',
    "      One topic per line, as <b>Name: word, word, word</b>. Keywords match whole words and are",
    "      case-insensitive; Hindi and other scripts work. Saved in this browser only.</p>",
    '    <textarea class="dv-input" id="dv-topics-text" rows="12" spellcheck="false"',
    '      style="font-family:var(--font-mono);font-size:var(--step--1);line-height:1.5;resize:vertical"></textarea>',
    "  </div>",
    '  <div class="dv-modal__foot">',
    '    <button class="dv-btn dv-btn--ghost" id="dv-topics-reset">Reset to defaults</button>',
    '    <button class="dv-btn" id="dv-topics-cancel">Cancel</button>',
    '    <button class="dv-btn dv-btn--primary" id="dv-topics-save">Save and recompute</button>',
    "  </div>",
    "</dialog>"
  ].join("\n");

  DV.SHELL = SHELL;

  function showLoading(label) {
    var node = $("#dv-loading");
    if (!node) return;
    $("#dv-loading-label").textContent = label || "Reading the archive…";
    $("#dv-loading-bar").style.width = "2%";
    node.classList.add("is-on");
  }
  function setLoading(frac) {
    var bar = $("#dv-loading-bar");
    if (bar) bar.style.width = Math.max(2, Math.min(100, Math.round(frac * 100))) + "%";
  }
  function hideLoading() {
    var node = $("#dv-loading");
    if (node) node.classList.remove("is-on");
  }

  DV.mountShell = function (target) {
    var host = target || $("#dv-app-root") || doc.body;
    host.innerHTML = SHELL;
  };

  DV.boot = function (payload) {
    if (!$("#dv-app")) DV.mountShell();
    S.payload = payload;
    S.gapHours = (payload.config && payload.config.gapHours) || 6;
    S.topics = loadTopics();

    try {
      var saved = localStorage.getItem("desvu.theme");
      if (saved) doc.documentElement.setAttribute("data-theme", saved);
    } catch (e) {}

    var app = $("#dv-app");
    if (app) app.classList.add("is-on");
    var intake = $("#dv-intake");
    if (intake) intake.style.display = "none";

    var meta = $("#dv-meta");
    if (meta) {
      meta.textContent = payload.participants.them + " × " + payload.participants.me +
        " · " + nf(payload.msgs.length) + " messages";
    }
    var title = payload.meta.name + " — " + payload.participants.them + " & " + payload.participants.me;
    doc.title = title;

    var gapSel = $("#dv-gap");
    if (gapSel) gapSel.value = String(S.gapHours);

    initTooltips();
    initSpotlight();
    bindChrome();
    switchPanel("chronicle");
    showLoading("Analysing " + nf(payload.msgs.length) + " messages…");

    return A.runAsync(payload, analysisOptions(), setLoading).then(function (stats) {
      S.stats = stats;
      var monthSel2 = $("#dv-month");
      if (monthSel2 && !monthSel2.dataset.filled) {
        monthSel2.dataset.filled = "1";
        stats.volume.monthly.forEach(function (m) {
          monthSel2.appendChild(el("option", { value: m.key, text: m.label + " (" + nf(m.all) + ")" }));
        });
      }
      renderAll();
      hideLoading();
    }).catch(function (err) {
      hideLoading();
      toast("Could not analyse this archive: " + (err && err.message ? err.message : err));
      throw err;
    });
  };
})(window, document);
