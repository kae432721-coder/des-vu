/* ==========================================================================
   dés vu — analytics engine
   The single implementation, shared by the CLI-compiled archive and the
   drag-and-drop app. It runs over the payload at load time, so every derived
   statistic can be recomputed live when the session gap changes, the two
   speakers are swapped, or the topic list is edited.

   The work is written as a generator so it can be driven two ways: straight
   through (run) for tests and small archives, or in chunks with progress
   (runAsync) so a large archive does not freeze the tab while it computes.
   ========================================================================== */
(function (root) {
  "use strict";

  var DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  var MONTH_NAMES = ["January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"];

  var SIDE_THEM = 0, SIDE_ME = 1;
  var F_MEDIA = 1, F_DELETED = 2, F_SHARE = 4;

  var CHUNK = 4000;

  /* Replies are capped by their own window, not by the session gap. Tying the
     two together meant a control labelled "6h gap" silently moved the median
     reply speed, which is a different question entirely. */
  var DEFAULT_REPLY_WINDOW_HOURS = 6;

  /* ------------------------------------------------------------ patterns -- */

  function safeRe(pattern, flags, fallback, fallbackFlags) {
    try { return new RegExp(pattern, flags); }
    catch (e) { return new RegExp(fallback, fallbackFlags || flags.replace("u", "")); }
  }

  var RE_URL = /https?:\/\/\S+|www\.\S+/gi;
  var RE_WORD = safeRe("[\\p{L}\\p{M}]{3,}", "gu", "[a-zA-Z\\u0900-\\u097F]{3,}", "g");
  var RE_EMOJI = safeRe(
    "\\p{Extended_Pictographic}(?:\\uFE0F|\\p{Emoji_Modifier})?" +
    "(?:\\u200D\\p{Extended_Pictographic}(?:\\uFE0F|\\p{Emoji_Modifier})?)*",
    "gu",
    "[\\u2600-\\u27bf\\ud83c-\\ud83e][\\ud000-\\udfff]?",
    "g"
  );

  function topicRegex(words) {
    var alts = words.map(function (w) {
      return String(w).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }).filter(Boolean).join("|");
    if (!alts) return null;
    // Unicode-aware word boundaries: \b is ASCII-only, so Devanagari keywords
    // never matched in the original.
    return safeRe(
      "(?<![\\p{L}\\p{N}_])(?:" + alts + ")(?![\\p{L}\\p{N}_])", "giu",
      "\\b(?:" + alts + ")\\b", "gi"
    );
  }

  /* ----------------------------------------------------------- defaults --- */

  var STOPWORDS = ("the be to of and a in that have i it for not on with he as you do at this but his by from " +
    "they we say her she or an will my one all would there their what so up out if about who get which go me when " +
    "make can like time no just him know take people into year your good some could them see other than then now " +
    "look only come its over think also back after use two how our work first well way even new want because any " +
    "these give day most us is are was were been has had did does doing am im ive id youre dont cant wont didnt " +
    "isnt arent wasnt werent yeah yes okay ok okk okkk oh ohh hey hi hello hmm hmmm haha hahaha lol lmao bro yea " +
    "nah nope yep sure media omitted image video audio sticker null https http com www message deleted edited " +
    "hai hain ho tha thi toh bhi aur par pe se ko ka ki ke mein mai main mera meri mere tera teri tere kya kyu " +
    "kyun kab kaha kahan kaise koi kuch ab abhi phir fir bas ek ye yeh wo woh us un na nhi nahi nai haan han hm " +
    "acha accha achha sahi baat kar kr raha rahi rahe rha rhi rhe gaya gayi gaye gya gyi gye yaar yr bhai arre " +
    "arey dekho dekh bola boli है हैं था थी और तो भी हुआ यार").split(/\s+/);

  var TOPICS = {
    "Affection & warmth": ["love", "miss", "missed", "missing", "cute", "sweet", "heart", "hug", "care",
      "pyaar", "pyar", "jaan", "baby", "babe", "cutie", "adorable", "special", "forever", "together", "dil"],
    "Plans & hangouts": ["meet", "meeting", "tomorrow", "tonight", "weekend", "plan", "plans", "free",
      "coming", "walk", "outside", "ready", "reach", "reached", "milte", "milna", "chalo", "chalna", "aao"],
    "Academics & career": ["class", "classes", "exam", "exams", "test", "study", "studying", "lecture",
      "college", "campus", "assignment", "project", "lab", "marks", "result", "paper", "notes", "semester",
      "hostel", "prof", "padhai", "internship", "placement", "interview"],
    "Late night & deep talks": ["sleep", "sleeping", "slept", "awake", "dream", "goodnight", "tired",
      "exhausted", "overthinking", "peace", "lonely", "life", "future", "honestly", "truth", "feel",
      "feeling", "neend", "soja", "raat"],
    "Humour & banter": ["hahaha", "hahahaha", "rofl", "funny", "joke", "joking", "kidding", "pagal",
      "mental", "stupid", "idiot", "cringe", "meme", "roast", "insane", "crazy"],
    "Music, film & anime": ["song", "songs", "music", "listen", "listening", "playlist", "spotify", "movie",
      "film", "watch", "watching", "series", "episode", "anime", "manga", "reel", "reels", "lyrics", "scene"],
    "Food & cravings": ["eat", "eating", "ate", "food", "dinner", "lunch", "breakfast", "chai", "coffee",
      "cafe", "hungry", "pizza", "maggi", "biryani", "snack", "chocolate", "icecream", "khana", "khaya", "bhook"],
    "Friction & repair": ["sorry", "apologize", "apologise", "mad", "angry", "upset", "hurt", "ignore",
      "ignoring", "busy", "fault", "mistake", "fight", "argue", "annoyed", "irritated", "gussa", "maaf", "naraz"]
  };

  /* -------------------------------------------------------------- utils --- */

  function median(sorted) {
    var n = sorted.length;
    if (!n) return 0;
    var m = n >> 1;
    return n % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
  }

  function quantile(sorted, q) {
    if (!sorted.length) return 0;
    var pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }

  function humanDuration(sec) {
    sec = Math.round(sec);
    if (sec <= 0) return "instant";
    if (sec < 60) return sec + "s";
    var m = Math.floor(sec / 60), s = sec % 60;
    if (m < 60) return s ? m + "m " + s + "s" : m + "m";
    var h = Math.floor(m / 60); m = m % 60;
    if (h < 24) return m ? h + "h " + m + "m" : h + "h";
    var d = Math.floor(h / 24); h = h % 24;
    return h ? d + "d " + h + "h" : d + "d";
  }

  function topOf(map, n) {
    return Array.from(map.entries())
      .sort(function (a, b) { return b[1] - a[1]; })
      .slice(0, n);
  }

  function pad2(n) { return n < 10 ? "0" + n : "" + n; }

  function formatClock(h, m) {
    var ampm = h >= 12 ? "PM" : "AM";
    var hh = h % 12; if (hh === 0) hh = 12;
    return hh + ":" + pad2(m) + " " + ampm;
  }

  /* Every timestamp is a wall clock encoded as UTC — always read with getUTC*. */
  function dayRecord(ts) {
    var d = new Date(ts * 1000);
    var y = d.getUTCFullYear(), mo = d.getUTCMonth(), day = d.getUTCDate();
    var wd = (d.getUTCDay() + 6) % 7;                    // 0 = Monday
    return {
      y: y, mo: mo, day: day, wd: wd,
      iso: y + "-" + pad2(mo + 1) + "-" + pad2(day),
      monthKey: y + "-" + pad2(mo + 1),
      monthLabel: MONTH_NAMES[mo].slice(0, 3) + " " + y,
      dateShort: pad2(day) + " " + MONTH_NAMES[mo] + " " + y,
      dateFull: DAY_NAMES[wd] + ", " + pad2(day) + " " + MONTH_NAMES[mo] + " " + y,
      weekday: DAY_NAMES[wd]
    };
  }

  /* A 100k-message archive spans at most a few thousand days. Building one
     record per day instead of one per message is the difference between a few
     thousand objects and a hundred thousand of them, each carrying six
     strings — which is what used to make a large archive crawl on a phone. */
  function buildCalendar(msgs) {
    var n = msgs.length;
    var dayIdx = new Int32Array(n);
    var hours = new Uint8Array(n);
    var mins = new Uint8Array(n);
    var days = [], seen = new Map();

    for (var i = 0; i < n; i++) {
      var ts = msgs[i][0];
      var dayKey = Math.floor(ts / 86400);
      var idx = seen.get(dayKey);
      if (idx === undefined) {
        idx = days.length;
        seen.set(dayKey, idx);
        days.push(dayRecord(ts));
      }
      dayIdx[i] = idx;
      var secOfDay = ts - dayKey * 86400;
      hours[i] = Math.floor(secOfDay / 3600);
      mins[i] = Math.floor((secOfDay % 3600) / 60);
    }
    return { dayIdx: dayIdx, hours: hours, mins: mins, days: days };
  }

  function isoWeekKey(d) {
    var dt = new Date(Date.UTC(d.y, d.mo, d.day));
    var day = (dt.getUTCDay() + 6) % 7;
    dt.setUTCDate(dt.getUTCDate() - day + 3);            // Thursday of this week
    var firstThu = new Date(Date.UTC(dt.getUTCFullYear(), 0, 4));
    var fday = (firstThu.getUTCDay() + 6) % 7;
    firstThu.setUTCDate(firstThu.getUTCDate() - fday + 3);
    var week = 1 + Math.round((dt - firstThu) / 604800000);
    return dt.getUTCFullYear() + "-W" + pad2(week);
  }

  function mondayOf(d) {
    var dt = new Date(Date.UTC(d.y, d.mo, d.day));
    dt.setUTCDate(dt.getUTCDate() - ((dt.getUTCDay() + 6) % 7));
    return pad2(dt.getUTCDate()) + " " + MONTH_NAMES[dt.getUTCMonth()].slice(0, 3) + " " + dt.getUTCFullYear();
  }

  function blank() { return { all: 0, them: 0, me: 0, words: 0 }; }

  function bump(b, side, words) {
    b.all++; b.words += words;
    if (side === SIDE_ME) b.me++; else b.them++;
  }

  function round1(x) { return Math.round(x * 10) / 10; }

  function mkTotals() {
    return { messages: 0, words: 0, chars: 0, media: 0, links: 0, questions: 0, shares: 0 };
  }
  function addTotals(t, words, chars, media, link, q, share) {
    t.messages++; t.words += words; t.chars += chars;
    if (media) t.media++;
    if (share) t.shares++;
    t.links += link; t.questions += q;
  }
  function finishTotals(t) {
    var denom = Math.max(1, t.messages - t.media);
    t.avgWords = round1(t.words / denom);
    t.avgChars = round1(t.chars / denom);
  }

  function mkGrid() {
    var g = new Array(7);
    for (var i = 0; i < 7; i++) g[i] = new Array(24).fill(0);
    return g;
  }

  function getOr(map, key, factory) {
    var v = map.get(key);
    if (!v) { v = factory(); map.set(key, v); }
    return v;
  }

  function seriesOf(map, labeller) {
    return Array.from(map.keys()).sort().map(function (k) {
      var v = map.get(k);
      return { key: k, label: labeller(k, v), all: v.all, them: v.them, me: v.me, words: v.words };
    });
  }

  function inc(map, k) { map.set(k, (map.get(k) || 0) + 1); }
  function sum(map) { var s = 0; map.forEach(function (v) { s += v; }); return s; }

  function pairObj(key) {
    return function (e) { var o = { count: e[1] }; o[key] = e[0]; return o; };
  }

  /* ========================================================================
     the pass itself, as a generator
     ======================================================================== */

  function* runGen(payload, opts) {
    opts = opts || {};
    var msgs = payload.msgs || [];
    var n = msgs.length;
    var gapHours = opts.gapHours != null ? opts.gapHours
      : (payload.config && payload.config.gapHours) || 6;
    var replyWindow = (opts.replyWindowHours != null ? opts.replyWindowHours
      : DEFAULT_REPLY_WINDOW_HOURS) * 3600;
    var swap = !!opts.swap;
    var topics = opts.topics || TOPICS;
    var stop = new Set(opts.stopwords || STOPWORDS);

    var cal = buildCalendar(msgs);
    var side = new Int8Array(n);
    for (var s0 = 0; s0 < n; s0++) {
      side[s0] = swap ? (msgs[s0][1] === SIDE_ME ? SIDE_THEM : SIDE_ME) : msgs[s0][1];
    }

    var view = {
      gapHours: gapHours,
      replyWindowHours: replyWindow / 3600,
      swap: swap,
      count: n,
      side: side,
      days: cal.days,
      dayIdx: cal.dayIdx,
      hours: cal.hours,
      mins: cal.mins,
      date: function (i) { return cal.days[cal.dayIdx[i]]; },
      hour: function (i) { return cal.hours[i]; },
      time: function (i) { return formatClock(cal.hours[i], cal.mins[i]); }
    };

    if (!n) return { empty: true, view: view };

    /* ---- pass 1: volume and temporal grids ------------------------------ */

    var totals = { all: mkTotals(), them: mkTotals(), me: mkTotals() };
    var yearly = new Map(), monthly = new Map(), weekly = new Map(), daily = new Map();
    var gridAll = mkGrid(), gridThem = mkGrid(), gridMe = mkGrid();
    var hourTotals = new Array(24).fill(0), wdTotals = new Array(7).fill(0);
    var platCount = [0, 0, 0];
    var monthLabels = new Map();

    for (var i = 0; i < n; i++) {
      if (i % CHUNK === 0 && i) yield i / (n * 3);
      var m = msgs[i];
      var d = cal.days[cal.dayIdx[i]];
      var sd = side[i];
      var hour = cal.hours[i];

      var media = (m[4] & F_MEDIA) !== 0;
      var share = (m[4] & F_SHARE) !== 0;
      var text = m[5] || "";
      var words = media ? 0 : (text.trim() ? text.trim().split(/\s+/).length : 0);
      var chars = media ? 0 : text.length;
      RE_URL.lastIndex = 0;
      var link = !media && RE_URL.test(text) ? 1 : 0;
      var q = !media && text.indexOf("?") !== -1 ? 1 : 0;

      var key = sd === SIDE_ME ? "me" : "them";
      addTotals(totals.all, words, chars, media, link, q, share);
      addTotals(totals[key], words, chars, media, link, q, share);

      bump(getOr(yearly, String(d.y), blank), sd, words);
      bump(getOr(monthly, d.monthKey, blank), sd, words);
      if (!monthLabels.has(d.monthKey)) monthLabels.set(d.monthKey, d.monthLabel);
      var wk = isoWeekKey(d);
      var w = getOr(weekly, wk, blank);
      bump(w, sd, words);
      if (!w.label) w.label = mondayOf(d);
      var dd = getOr(daily, d.iso, function () {
        return { all: 0, them: 0, me: 0, words: 0, label: d.dateShort };
      });
      bump(dd, sd, words);

      gridAll[d.wd][hour]++;
      (sd === SIDE_ME ? gridMe : gridThem)[d.wd][hour]++;
      hourTotals[hour]++;
      wdTotals[d.wd]++;
      platCount[m[3]] = (platCount[m[3]] || 0) + 1;
    }

    finishTotals(totals.all); finishTotals(totals.them); finishTotals(totals.me);

    var days = Array.from(daily.keys()).sort();
    var streak = computeStreaks(days, daily);
    var topDays = Array.from(daily.entries())
      .map(function (e) { return { iso: e[0], label: e[1].label, all: e[1].all, them: e[1].them, me: e[1].me }; })
      .sort(function (a, b) { return b.all - a.all; })
      .slice(0, 8);

    var firstD = cal.days[cal.dayIdx[0]], lastD = cal.days[cal.dayIdx[n - 1]];
    var spanDays = Math.max(1, Math.round(
      (Date.UTC(lastD.y, lastD.mo, lastD.day) - Date.UTC(firstD.y, firstD.mo, firstD.day)) / 86400000) + 1);

    /* ---- pass 2: cadence -------------------------------------------------- */

    var cadence = yield* cadenceGen(msgs, view, cal, gapHours, replyWindow, n);

    /* ---- pass 3: lexicon and topics --------------------------------------- */

    var lexical = yield* lexicalGen(msgs, side, stop, n);
    var topicResult = yield* topicsGen(msgs, view, cal, topics, monthLabels, n);

    var sessions = computeSessions(msgs);

    var peakHour = hourTotals.indexOf(Math.max.apply(null, hourTotals));
    var peakWd = wdTotals.indexOf(Math.max.apply(null, wdTotals));
    var lateNight = [23, 0, 1, 2, 3, 4].reduce(function (a, h) { return a + hourTotals[h]; }, 0);
    var morning = [5, 6, 7, 8, 9, 10].reduce(function (a, h) { return a + hourTotals[h]; }, 0);

    return {
      empty: false,
      view: view,
      volume: {
        totals: totals,
        span: {
          first: firstD.dateFull,
          last: lastD.dateFull,
          calendarDays: spanDays,
          activeDays: days.length,
          consistency: round1((days.length / spanDays) * 100),
          perActiveDay: round1(n / Math.max(1, days.length))
        },
        streaks: streak,
        topDays: topDays,
        yearly: seriesOf(yearly, function (k) { return k; }),
        monthly: seriesOf(monthly, function (k) { return monthLabels.get(k) || k; }),
        weekly: seriesOf(weekly, function (k, v) { return v.label || k; }),
        daily: daily
      },
      cadence: cadence,
      lexical: lexical,
      topics: topicResult,
      temporal: {
        grid: { all: gridAll, them: gridThem, me: gridMe },
        dayNames: DAY_NAMES,
        hourTotals: hourTotals,
        weekdayTotals: wdTotals,
        peaks: {
          hour: peakHour,
          hourLabel: formatClock(peakHour, 0),
          weekday: peakWd,
          weekdayName: DAY_NAMES[peakWd],
          lateNightPct: round1((lateNight / n) * 100),
          morningPct: round1((morning / n) * 100)
        },
        calendar: daily,
        platforms: { wp: platCount[0] || 0, ig: platCount[1] || 0, tg: platCount[2] || 0 },
        sessions: sessions
      }
    };
  }

  /* ------------------------------------------------------------ cadence --- */

  function* cadenceGen(msgs, view, cal, gapHours, replyWindow, n) {
    var thresholds = { "3h": 10800, "6h": 21600, "12h": 43200, "24h": 86400 };
    var primary = gapHours * 3600;
    var byGap = {}, k;
    for (k in thresholds) byGap[k] = { them: 0, me: 0, all: 0 };
    var firstOfDay = { them: 0, me: 0, all: 0 };
    var monthlyInit = new Map();
    var replies = { them: [], me: [] };
    var bursts = { them: 0, me: 0 };
    var maxBurst = { them: 1, me: 1 };
    var silences = [];
    var seenDays = new Set();
    var side = view.side;

    function sideKey(s) { return s === SIDE_ME ? "me" : "them"; }

    var d0 = cal.days[cal.dayIdx[0]];
    var first = sideKey(side[0]);
    for (k in thresholds) { byGap[k][first]++; byGap[k].all++; }
    firstOfDay[first]++; firstOfDay.all++;
    seenDays.add(d0.iso);
    var mi0 = getOr(monthlyInit, d0.monthKey, function () {
      return { them: 0, me: 0, label: d0.monthLabel };
    });
    mi0[first]++;

    var burstSide = side[0], burstLen = 1;

    function closeBurst() {
      var key = sideKey(burstSide);
      if (burstLen >= 3) bursts[key]++;
      if (burstLen > maxBurst[key]) maxBurst[key] = burstLen;
    }

    for (var i = 1; i < n; i++) {
      if (i % CHUNK === 0) yield (n + i) / (n * 3);
      var delta = Math.max(0, msgs[i][0] - msgs[i - 1][0]);
      var sd = side[i], key2 = sideKey(sd);
      var d = cal.days[cal.dayIdx[i]];

      if (!seenDays.has(d.iso)) {
        seenDays.add(d.iso);
        firstOfDay[key2]++; firstOfDay.all++;
      }
      for (k in thresholds) {
        if (delta >= thresholds[k]) { byGap[k][key2]++; byGap[k].all++; }
      }
      if (delta >= primary) {
        var mi = getOr(monthlyInit, d.monthKey, function () {
          return { them: 0, me: 0, label: d.monthLabel };
        });
        mi[key2]++;
      }
      // silences are independent of the configured gap, so raising it above
      // 24h no longer hides every long silence
      if (delta >= 86400) {
        silences.push({
          gapDays: round1(delta / 86400),
          human: humanDuration(delta),
          side: key2,
          date: d.dateShort,
          ts: msgs[i][0],
          index: i,
          opening: (msgs[i][5] || "").slice(0, 110)
        });
      }

      if (sd !== side[i - 1]) {
        if (delta > 0 && delta <= replyWindow) replies[key2].push(delta);
        closeBurst();
        burstSide = sd; burstLen = 1;
      } else if (delta <= 900) {
        burstLen++;
      } else {
        closeBurst();
        burstLen = 1;
      }
    }
    closeBurst();   // the original never counted the final burst

    var replySummary = {};
    ["them", "me"].forEach(function (s) {
      var arr = replies[s].slice().sort(function (a, b) { return a - b; });
      var med = median(arr);
      var avg = arr.length ? arr.reduce(function (a, b) { return a + b; }, 0) / arr.length : 0;
      var fast = 0;
      for (var j = 0; j < arr.length; j++) { if (arr[j] <= 60) fast++; else break; }
      replySummary[s] = {
        medianSec: Math.round(med), medianHuman: humanDuration(med),
        avgSec: Math.round(avg), avgHuman: humanDuration(avg),
        p90Sec: Math.round(quantile(arr, 0.9)), p90Human: humanDuration(quantile(arr, 0.9)),
        underMinutePct: round1((fast / Math.max(1, arr.length)) * 100),
        samples: arr.length
      };
    });

    // ordered by when the silence was broken, newest first, so the column of
    // dates reads as one timeline; the gap column still says which were longest
    silences.sort(function (a, b) { return b.ts - a.ts; });

    return {
      gapHours: gapHours,
      replyWindowHours: replyWindow / 3600,
      byGap: byGap,
      firstOfDay: firstOfDay,
      monthly: Array.from(monthlyInit.keys()).sort().map(function (mk) {
        var v = monthlyInit.get(mk);
        return { key: mk, label: v.label, them: v.them, me: v.me };
      }),
      reply: replySummary,
      bursts: { threePlus: bursts, longestRun: maxBurst },
      // every gap of a day or more, not just the ten longest
      silences: silences
    };
  }

  /* ------------------------------------------------------------ lexicon --- */

  function* lexicalGen(msgs, side, stop, n) {
    var all = new Map(), bySide = { them: new Map(), me: new Map() };
    var bigrams = new Map();
    var emoji = new Map(), emojiSide = { them: new Map(), me: new Map() };

    for (var i = 0; i < n; i++) {
      if (i % CHUNK === 0 && i) yield (2 * n + i) / (n * 3);
      if (msgs[i][4] & F_MEDIA) continue;
      var key = side[i] === SIDE_ME ? "me" : "them";
      var text = (msgs[i][5] || "").replace(RE_URL, " ");

      RE_EMOJI.lastIndex = 0;
      var em;
      while ((em = RE_EMOJI.exec(text)) !== null) {
        inc(emoji, em[0]); inc(emojiSide[key], em[0]);
        if (em.index === RE_EMOJI.lastIndex) RE_EMOJI.lastIndex++;
      }

      RE_WORD.lastIndex = 0;
      var toks = text.toLowerCase().match(RE_WORD);
      if (!toks) continue;
      var kept = [];
      for (var t = 0; t < toks.length; t++) if (!stop.has(toks[t])) kept.push(toks[t]);
      for (var j = 0; j < kept.length; j++) {
        inc(all, kept[j]); inc(bySide[key], kept[j]);
        if (j + 1 < kept.length) inc(bigrams, kept[j] + " " + kept[j + 1]);
      }
    }

    var totalThem = sum(bySide.them), totalMe = sum(bySide.me);
    var signature = {
      them: signatureWords(bySide.them, bySide.me, totalThem, totalMe, all),
      me: signatureWords(bySide.me, bySide.them, totalMe, totalThem, all)
    };

    return {
      vocabulary: { all: all.size, them: bySide.them.size, me: bySide.me.size },
      topWords: topOf(all, 60).map(function (e) {
        return { word: e[0], count: e[1], them: bySide.them.get(e[0]) || 0, me: bySide.me.get(e[0]) || 0 };
      }),
      topThem: topOf(bySide.them, 30).map(pairObj("word")),
      topMe: topOf(bySide.me, 30).map(pairObj("word")),
      signature: signature,
      phrases: topOf(bigrams, 30).map(pairObj("phrase")),
      emoji: topOf(emoji, 24).map(function (e) {
        return { emoji: e[0], count: e[1], them: emojiSide.them.get(e[0]) || 0, me: emojiSide.me.get(e[0]) || 0 };
      }),
      emojiTotal: sum(emoji)
    };
  }

  /* Log-odds ratio with an informative Dirichlet prior (Monroe, Colaresi &
     Quinn 2008), reported as a z-score. The previous smoothed frequency ratio
     was unstable for rare words — a word used four times by one side and never
     by the other scored higher than a genuine habit, which is why the table
     used to show absurdities like ×120. Dividing by the standard error damps
     exactly that, so the ranking reflects evidence rather than rarity. */
  var PRIOR_STRENGTH = 500;

  function signatureWords(mine, theirs, totalMine, totalTheirs, corpus) {
    var out = [];
    var corpusTotal = Math.max(1, sum(corpus));
    totalMine = Math.max(1, totalMine);
    totalTheirs = Math.max(1, totalTheirs);

    mine.forEach(function (count, word) {
      if (count < 4) return;
      var other = theirs.get(word) || 0;
      var alpha = PRIOR_STRENGTH * ((corpus.get(word) || 0) / corpusTotal);
      if (alpha <= 0) alpha = 0.01;
      var a = count + alpha, b = totalMine + PRIOR_STRENGTH - count - alpha;
      var c = other + alpha, d = totalTheirs + PRIOR_STRENGTH - other - alpha;
      if (b <= 0 || d <= 0) return;
      var delta = Math.log(a / b) - Math.log(c / d);
      var variance = 1 / a + 1 / c;
      var z = delta / Math.sqrt(variance);
      out.push({
        word: word, count: count, other: other,
        z: Math.round(z * 100) / 100,
        logOdds: Math.round(delta * 100) / 100
      });
    });
    out.sort(function (a, b) { return b.z - a.z; });
    return out.slice(0, 20);
  }

  /* ------------------------------------------------------------- topics --- */

  function* topicsGen(msgs, view, cal, topics, monthLabels, n) {
    var names = Object.keys(topics);
    var compiled = [];
    for (var c = 0; c < names.length; c++) {
      var re = topicRegex(topics[names[c]] || []);
      if (re) compiled.push({ name: names[c], re: re });
    }
    var months = Array.from(monthLabels.keys()).sort();
    var monthIdx = new Map(months.map(function (m, ix) { return [m, ix]; }));

    var state = compiled.map(function () {
      return {
        all: 0, them: 0, me: 0,
        hits: new Map(),
        monthly: new Array(months.length).fill(0),
        hourly: new Array(24).fill(0),
        weekday: new Array(7).fill(0),
        samples: []
      };
    });

    for (var i = 0; i < n; i++) {
      if (i % CHUNK === 0 && i) yield (2 * n + i) / (n * 3);
      if (msgs[i][4] & F_MEDIA) continue;
      var text = msgs[i][5] || "";
      if (!text) continue;
      var d = cal.days[cal.dayIdx[i]];
      var sd = view.side[i] === SIDE_ME ? "me" : "them";
      var mi = monthIdx.get(d.monthKey);
      var hour = cal.hours[i];

      for (var t = 0; t < compiled.length; t++) {
        compiled[t].re.lastIndex = 0;
        var matches = text.match(compiled[t].re);
        if (!matches) continue;
        var st = state[t];
        st.all++; st[sd]++;
        for (var k = 0; k < matches.length; k++) inc(st.hits, matches[k].toLowerCase());
        if (mi !== undefined) st.monthly[mi]++;
        st.hourly[hour]++;
        st.weekday[d.wd]++;
        if (st.samples.length < 6 && text.length > 14) {
          st.samples.push({ index: i, date: d.dateShort, side: sd, text: text.slice(0, 130) });
        }
      }
    }

    var list = compiled.map(function (cc, t) {
      var st = state[t];
      return {
        topic: cc.name,
        all: st.all, them: st.them, me: st.me,
        themPct: round1((st.them / Math.max(1, st.all)) * 100),
        mePct: round1((st.me / Math.max(1, st.all)) * 100),
        keywords: topOf(st.hits, 8).map(pairObj("word")),
        monthly: st.monthly, hourly: st.hourly, weekday: st.weekday,
        samples: st.samples
      };
    }).sort(function (a, b) { return b.all - a.all; });

    return {
      months: months.map(function (m) { return { key: m, label: monthLabels.get(m) }; }),
      list: list
    };
  }

  /* ------------------------------------------------------------ helpers --- */

  function computeStreaks(days, daily) {
    if (!days.length) return { longest: { days: 0 }, latest: { days: 0 } };
    var bestLen = 1, bestStart = days[0], bestEnd = days[0];
    var curLen = 1, curStart = days[0];
    var prev = Date.parse(days[0] + "T00:00:00Z");

    for (var i = 1; i < days.length; i++) {
      var cur = Date.parse(days[i] + "T00:00:00Z");
      var diff = Math.round((cur - prev) / 86400000);
      if (diff === 1) {
        curLen++;
      } else {
        if (curLen > bestLen) { bestLen = curLen; bestStart = curStart; bestEnd = days[i - 1]; }
        curLen = 1; curStart = days[i];
      }
      prev = cur;
    }
    if (curLen > bestLen) { bestLen = curLen; bestStart = curStart; bestEnd = days[days.length - 1]; }

    return {
      longest: { days: bestLen, start: daily.get(bestStart).label, end: daily.get(bestEnd).label },
      latest: { days: curLen, start: daily.get(curStart).label, end: daily.get(days[days.length - 1]).label }
    };
  }

  /* Messages from different apps within the same minute are not one
     conversation. Clustering happens per platform, then the blocks are laid
     along a single chronological spine. */
  function computeSessions(msgs) {
    var gap = 35 * 60;
    var open = {}, sessions = [];
    for (var i = 0; i < msgs.length; i++) {
      var p = msgs[i][3];
      var cur = open[p];
      if (cur && msgs[i][0] - cur.lastTs <= gap) {
        cur.idx.push(i);
        cur.lastTs = msgs[i][0];
      } else {
        if (cur) sessions.push(cur);
        open[p] = { plat: p, startTs: msgs[i][0], lastTs: msgs[i][0], idx: [i] };
      }
    }
    for (var k in open) if (open[k]) sessions.push(open[k]);
    sessions.sort(function (a, b) { return a.startTs - b.startTs; });
    for (var s = 0; s < sessions.length; s++) {
      sessions[s].id = s;
      sessions[s].count = sessions[s].idx.length;
    }
    return sessions;
  }

  /* ---------------------------------------------------------- the drivers -- */

  function run(payload, opts) {
    var it = runGen(payload, opts), step;
    do { step = it.next(); } while (!step.done);
    return step.value;
  }

  /* Chunked, so the tab stays responsive and a progress bar can move while a
     large archive is analysed. */
  function runAsync(payload, opts, onProgress) {
    return new Promise(function (resolve, reject) {
      var it = runGen(payload, opts);
      function pump() {
        try {
          var started = (root.performance || Date).now();
          var step;
          do {
            step = it.next();
            if (step.done) { resolve(step.value); return; }
          } while ((root.performance || Date).now() - started < 24);
          if (onProgress) onProgress(step.value || 0);
          (root.requestAnimationFrame || setTimeout)(pump, 0);
        } catch (e) { reject(e); }
      }
      pump();
    });
  }

  root.DesVuAnalytics = {
    run: run,
    runAsync: runAsync,
    DAY_NAMES: DAY_NAMES,
    MONTH_NAMES: MONTH_NAMES,
    STOPWORDS: STOPWORDS,
    TOPICS: TOPICS,
    F_MEDIA: F_MEDIA,
    F_DELETED: F_DELETED,
    F_SHARE: F_SHARE,
    humanDuration: humanDuration,
    formatClock: formatClock
  };
})(typeof self !== "undefined" ? self : this);
