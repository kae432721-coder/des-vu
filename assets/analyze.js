/* ==========================================================================
   dés vu — analytics engine
   The single implementation, shared by the CLI-compiled archive and the
   drag-and-drop app. It runs over the payload at load time, so every derived
   statistic can be recomputed live when the session gap changes or the two
   speakers are swapped.
   ========================================================================== */
(function (root) {
  "use strict";

  var DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  var MONTH_NAMES = ["January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"];

  var SIDE_THEM = 0, SIDE_ME = 1;
  var F_MEDIA = 1;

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
      return w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }).join("|");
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

  /* Every timestamp is a wall clock encoded as UTC — always read with getUTC*. */
  function dateFields(ts) {
    var d = new Date(ts * 1000);
    var y = d.getUTCFullYear(), mo = d.getUTCMonth(), day = d.getUTCDate();
    var wd = (d.getUTCDay() + 6) % 7;                    // 0 = Monday
    return {
      y: y, mo: mo, day: day, wd: wd,
      hour: d.getUTCHours(), min: d.getUTCMinutes(),
      iso: y + "-" + pad2(mo + 1) + "-" + pad2(day),
      monthKey: y + "-" + pad2(mo + 1),
      monthLabel: MONTH_NAMES[mo].slice(0, 3) + " " + y,
      dateShort: pad2(day) + " " + MONTH_NAMES[mo] + " " + y,
      dateFull: DAY_NAMES[wd] + ", " + pad2(day) + " " + MONTH_NAMES[mo] + " " + y,
      weekday: DAY_NAMES[wd],
      timeLabel: formatClock(d.getUTCHours(), d.getUTCMinutes())
    };
  }

  function formatClock(h, m) {
    var ampm = h >= 12 ? "PM" : "AM";
    var hh = h % 12; if (hh === 0) hh = 12;
    return hh + ":" + pad2(m) + " " + ampm;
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

  /* ========================================================================
     main
     ======================================================================== */

  function run(payload, opts) {
    opts = opts || {};
    var msgs = payload.msgs || [];
    var gapHours = opts.gapHours != null ? opts.gapHours : (payload.config && payload.config.gapHours) || 6;
    var swap = !!opts.swap;
    var topics = opts.topics || TOPICS;
    var stop = new Set(opts.stopwords || STOPWORDS);
    var n = msgs.length;

    var view = {
      gapHours: gapHours,
      swap: swap,
      count: n,
      dates: new Array(n),
      side: new Int8Array(n)
    };
    if (!n) return { empty: true, view: view };

    /* ---- pass 1: dates, sides, volume, temporal grids -------------------- */

    var totals = {
      all: mkTotals(), them: mkTotals(), me: mkTotals()
    };
    var yearly = new Map(), monthly = new Map(), weekly = new Map(), daily = new Map();
    var gridAll = mkGrid(), gridThem = mkGrid(), gridMe = mkGrid();
    var hourTotals = new Array(24).fill(0), wdTotals = new Array(7).fill(0);
    var platCount = [0, 0, 0];
    var monthLabels = new Map();

    for (var i = 0; i < n; i++) {
      var m = msgs[i];
      var d = dateFields(m[0]);
      view.dates[i] = d;
      var side = swap ? (m[1] === SIDE_ME ? SIDE_THEM : SIDE_ME) : m[1];
      view.side[i] = side;

      var media = (m[4] & F_MEDIA) !== 0;
      var text = m[5] || "";
      var words = media ? 0 : (text.trim() ? text.trim().split(/\s+/).length : 0);
      var chars = media ? 0 : text.length;
      RE_URL.lastIndex = 0;
      var link = !media && RE_URL.test(text) ? 1 : 0;
      var q = !media && text.indexOf("?") !== -1 ? 1 : 0;

      var key = side === SIDE_ME ? "me" : "them";
      addTotals(totals.all, words, chars, media, link, q);
      addTotals(totals[key], words, chars, media, link, q);

      getOr(yearly, String(d.y), blank); bump(yearly.get(String(d.y)), side, words);
      getOr(monthly, d.monthKey, blank); bump(monthly.get(d.monthKey), side, words);
      if (!monthLabels.has(d.monthKey)) monthLabels.set(d.monthKey, d.monthLabel);
      var wk = isoWeekKey(d);
      var w = getOr(weekly, wk, blank); bump(w, side, words);
      if (!w.label) w.label = mondayOf(d);
      var dd = getOr(daily, d.iso, function () { return { all: 0, them: 0, me: 0, words: 0, label: d.dateShort }; });
      bump(dd, side, words);

      gridAll[d.wd][d.hour]++;
      (side === SIDE_ME ? gridMe : gridThem)[d.wd][d.hour]++;
      hourTotals[d.hour]++;
      wdTotals[d.wd]++;
      platCount[m[3]] = (platCount[m[3]] || 0) + 1;
    }

    finishTotals(totals.all); finishTotals(totals.them); finishTotals(totals.me);

    /* ---- streaks and peak days ------------------------------------------ */

    var days = Array.from(daily.keys()).sort();
    var streak = computeStreaks(days, daily);
    var topDays = Array.from(daily.entries())
      .map(function (e) { return { iso: e[0], label: e[1].label, all: e[1].all, them: e[1].them, me: e[1].me }; })
      .sort(function (a, b) { return b.all - a.all; })
      .slice(0, 8);

    var firstD = view.dates[0], lastD = view.dates[n - 1];
    var spanDays = Math.max(1, Math.round(
      (Date.UTC(lastD.y, lastD.mo, lastD.day) - Date.UTC(firstD.y, firstD.mo, firstD.day)) / 86400000) + 1);

    /* ---- pass 2: cadence ------------------------------------------------- */

    var cadence = computeCadence(msgs, view, gapHours);

    /* ---- pass 3: lexicon and topics -------------------------------------- */

    var lexical = computeLexical(msgs, view, stop);
    var topicResult = computeTopics(msgs, view, topics, monthLabels);

    /* ---- sessions -------------------------------------------------------- */

    var sessions = computeSessions(msgs, view);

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

  /* ------------------------------------------------------------ helpers --- */

  function round1(x) { return Math.round(x * 10) / 10; }

  function mkTotals() {
    return { messages: 0, words: 0, chars: 0, media: 0, links: 0, questions: 0 };
  }
  function addTotals(t, words, chars, media, link, q) {
    t.messages++; t.words += words; t.chars += chars;
    if (media) t.media++;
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

  function computeCadence(msgs, view, gapHours) {
    var n = msgs.length;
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

    function sideKey(s) { return s === SIDE_ME ? "me" : "them"; }

    var first = sideKey(view.side[0]);
    for (k in thresholds) { byGap[k][first]++; byGap[k].all++; }
    firstOfDay[first]++; firstOfDay.all++;
    seenDays.add(view.dates[0].iso);
    var mi0 = getOr(monthlyInit, view.dates[0].monthKey,
      function () { return { them: 0, me: 0, label: view.dates[0].monthLabel }; });
    mi0[first]++;

    var burstSide = view.side[0], burstLen = 1;

    function closeBurst() {
      var key = sideKey(burstSide);
      if (burstLen >= 3) bursts[key]++;
      if (burstLen > maxBurst[key]) maxBurst[key] = burstLen;
    }

    for (var i = 1; i < n; i++) {
      var delta = Math.max(0, msgs[i][0] - msgs[i - 1][0]);
      var side = view.side[i], key2 = sideKey(side);
      var d = view.dates[i];

      if (!seenDays.has(d.iso)) {
        seenDays.add(d.iso);
        firstOfDay[key2]++; firstOfDay.all++;
      }
      for (k in thresholds) {
        if (delta >= thresholds[k]) { byGap[k][key2]++; byGap[k].all++; }
      }
      if (delta >= primary) {
        var mi = getOr(monthlyInit, d.monthKey,
          function () { return { them: 0, me: 0, label: d.monthLabel }; });
        mi[key2]++;
      }
      // silences are independent of the configured gap, so raising --gap above
      // 24h no longer hides every long silence (a bug in the original)
      if (delta >= 86400) {
        silences.push({
          gapDays: round1(delta / 86400),
          human: humanDuration(delta),
          side: key2,
          who: side,
          date: d.dateShort,
          index: i,
          opening: (msgs[i][5] || "").slice(0, 110)
        });
      }

      if (side !== view.side[i - 1]) {
        if (delta > 0 && delta <= primary) replies[key2].push(delta);
        closeBurst();
        burstSide = side; burstLen = 1;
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
      for (var j = 0; j < arr.length; j++) if (arr[j] <= 60) fast++; else break;
      replySummary[s] = {
        medianSec: Math.round(med), medianHuman: humanDuration(med),
        avgSec: Math.round(avg), avgHuman: humanDuration(avg),
        p90Sec: Math.round(quantile(arr, 0.9)), p90Human: humanDuration(quantile(arr, 0.9)),
        underMinutePct: round1((fast / Math.max(1, arr.length)) * 100),
        samples: arr.length
      };
    });

    silences.sort(function (a, b) { return b.gapDays - a.gapDays; });

    return {
      gapHours: gapHours,
      byGap: byGap,
      firstOfDay: firstOfDay,
      monthly: Array.from(monthlyInit.keys()).sort().map(function (mk) {
        var v = monthlyInit.get(mk);
        return { key: mk, label: v.label, them: v.them, me: v.me };
      }),
      reply: replySummary,
      bursts: { threePlus: bursts, longestRun: maxBurst },
      silences: silences.slice(0, 10)
    };
  }

  function computeLexical(msgs, view, stop) {
    var all = new Map(), bySide = { them: new Map(), me: new Map() };
    var bigrams = new Map();
    var emoji = new Map(), emojiSide = { them: new Map(), me: new Map() };

    for (var i = 0; i < msgs.length; i++) {
      if (msgs[i][4] & F_MEDIA) continue;
      var key = view.side[i] === SIDE_ME ? "me" : "them";
      var text = (msgs[i][5] || "").replace(RE_URL, " ");

      RE_EMOJI.lastIndex = 0;
      var em;
      while ((em = RE_EMOJI.exec(text)) !== null) {
        inc(emoji, em[0]); inc(emojiSide[key], em[0]);
        if (em.index === RE_EMOJI.lastIndex) RE_EMOJI.lastIndex++;
      }

      var lower = text.toLowerCase();
      RE_WORD.lastIndex = 0;
      var toks = lower.match(RE_WORD);
      if (!toks) continue;
      var kept = [];
      for (var t = 0; t < toks.length; t++) {
        if (!stop.has(toks[t])) kept.push(toks[t]);
      }
      for (var j = 0; j < kept.length; j++) {
        inc(all, kept[j]); inc(bySide[key], kept[j]);
        if (j + 1 < kept.length) inc(bigrams, kept[j] + " " + kept[j + 1]);
      }
    }

    var totalThem = sum(bySide.them), totalMe = sum(bySide.me);
    var signature = {
      them: signatureWords(bySide.them, bySide.me, totalThem, totalMe),
      me: signatureWords(bySide.me, bySide.them, totalMe, totalThem)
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

  function pairObj(key) {
    return function (e) { var o = { count: e[1] }; o[key] = e[0]; return o; };
  }

  function inc(map, k) { map.set(k, (map.get(k) || 0) + 1); }
  function sum(map) { var s = 0; map.forEach(function (v) { s += v; }); return s; }

  /* Smoothed relative-frequency ratio: how much more often one side reaches
     for a word than the other, damped by how often it is used at all. */
  function signatureWords(mine, theirs, totalMine, totalTheirs) {
    var out = [];
    totalMine = Math.max(1, totalMine); totalTheirs = Math.max(1, totalTheirs);
    mine.forEach(function (count, word) {
      if (count < 4) return;
      var other = theirs.get(word) || 0;
      var ratio = ((count + 1) / totalMine) / ((other + 1) / totalTheirs);
      out.push({ word: word, count: count, other: other, affinity: Math.round(ratio * 100) / 100 });
    });
    out.sort(function (a, b) {
      return (b.affinity * Math.pow(b.count, 0.4)) - (a.affinity * Math.pow(a.count, 0.4));
    });
    return out.slice(0, 20);
  }

  function computeTopics(msgs, view, topics, monthLabels) {
    var names = Object.keys(topics);
    var compiled = names.map(function (name) {
      return { name: name, re: topicRegex(topics[name]) };
    });
    var months = Array.from(monthLabels.keys()).sort();
    var monthIdx = new Map(months.map(function (m, i) { return [m, i]; }));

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

    for (var i = 0; i < msgs.length; i++) {
      if (msgs[i][4] & F_MEDIA) continue;
      var text = msgs[i][5] || "";
      if (!text) continue;
      var d = view.dates[i];
      var side = view.side[i] === SIDE_ME ? "me" : "them";
      var mi = monthIdx.get(d.monthKey);

      for (var t = 0; t < compiled.length; t++) {
        compiled[t].re.lastIndex = 0;
        var matches = text.match(compiled[t].re);
        if (!matches) continue;
        var s = state[t];
        s.all++; s[side]++;
        for (var k = 0; k < matches.length; k++) inc(s.hits, matches[k].toLowerCase());
        if (mi !== undefined) s.monthly[mi]++;
        s.hourly[d.hour]++;
        s.weekday[d.wd]++;
        if (s.samples.length < 6 && text.length > 14) {
          s.samples.push({ index: i, date: d.dateShort, side: side, text: text.slice(0, 130) });
        }
      }
    }

    var list = compiled.map(function (c, t) {
      var s = state[t];
      return {
        topic: c.name,
        all: s.all, them: s.them, me: s.me,
        themPct: round1((s.them / Math.max(1, s.all)) * 100),
        mePct: round1((s.me / Math.max(1, s.all)) * 100),
        keywords: topOf(s.hits, 8).map(pairObj("word")),
        monthly: s.monthly, hourly: s.hourly, weekday: s.weekday,
        samples: s.samples
      };
    }).sort(function (a, b) { return b.all - a.all; });

    return {
      months: months.map(function (m) { return { key: m, label: monthLabels.get(m) }; }),
      list: list
    };
  }

  /* Messages from different apps within the same minute are not one
     conversation. Clustering happens per platform, then the blocks are laid
     along a single chronological spine. */
  function computeSessions(msgs, view) {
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

  root.DesVuAnalytics = {
    run: run,
    DAY_NAMES: DAY_NAMES,
    MONTH_NAMES: MONTH_NAMES,
    STOPWORDS: STOPWORDS,
    TOPICS: TOPICS,
    dateFields: dateFields,
    humanDuration: humanDuration,
    formatClock: formatClock
  };
})(typeof self !== "undefined" ? self : this);
