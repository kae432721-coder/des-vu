#!/usr/bin/env python3
"""Generate synthetic exports covering every parser path and known bug."""
import os, random, json
from datetime import datetime, timedelta

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures")
os.makedirs(OUT, exist_ok=True)
random.seed(7)

A, B = "Ira Mehta", "Kabir"
START = datetime(2026, 1, 6, 9, 12)

OPEN = ["morning", "did you sleep at all", "look at this", "are you free tonight",
        "exam went okay I think", "sending the notes now", "chai?", "miss you yaar",
        "that song is stuck in my head", "sorry I was in a lecture", "kya kar rahe ho"]
REPLY = ["haha yes", "give me ten minutes", "that is so cute", "same honestly",
         "tomorrow works", "no way 😭", "okay okay I am coming", "love this one 🥹",
         "I will call after dinner", "you always say that 😂", "nahi yaar"]

def wa_line(dt, who, text):
    ap = "am" if dt.hour < 12 else "pm"
    h = dt.hour % 12 or 12
    return "{}/{}/{}, {}:{:02d} {} - {}: {}".format(
        dt.day, dt.month, dt.year, h, dt.minute, ap, who, text)

# ---- WhatsApp: two overlapping backups of the same chat ---------------------
lines = ["06/01/2026, 9:10 am - Messages and calls are end-to-end encrypted. No one outside of this chat can read them.",
         "06/01/2026, 9:11 am - Ira Mehta created group \"notes\""]
t = START
for day in range(220):
    t = START + timedelta(days=day, hours=random.randint(0, 11))
    for _ in range(random.randint(2, 16)):
        who = A if random.random() > 0.47 else B
        lines.append(wa_line(t, who, random.choice(OPEN if who == A else REPLY)))
        t += timedelta(minutes=random.randint(1, 22))

# multi-line message
lines.append(wa_line(t, A, "listen to this"))
lines.append("it goes like")
lines.append("  something something")
t += timedelta(minutes=3)
lines.append(wa_line(t, B, "<Media omitted>"))
t += timedelta(minutes=1)
# REGRESSION: both sides say the same thing in the same minute — the old key
# (no sender, no platform) collapsed these into one and dropped the second.
lines.append(wa_line(t, A, "ok"))
lines.append(wa_line(t, B, "ok"))
lines.append(wa_line(t, A, "ok"))
t += timedelta(minutes=2)
lines.append(wa_line(t, B, "This message was deleted"))
t += timedelta(minutes=4)
# a shared reel: the whole caption arrives as one message
REEL_CAPTION = ("when you finally get the hang of it after three weeks of trying and your "
                "hands stop shaking mid-way through the second attempt, that feeling is "
                "unmatched honestly. part 4 of the series, full tutorial on the channel, "
                "link in bio, tag someone who needs to see this today")
lines.append(wa_line(t, A, "https://www.instagram.com/reel/C8xQ2nKpL1z/ " + REEL_CAPTION))
t += timedelta(minutes=2)
lines.append(wa_line(t, B, "https://www.instagram.com/p/C8xQ2nKpAAA/ look at the third slide"))
t += timedelta(minutes=3)
# a long typed message, not a share - must not be labelled a reel
lines.append(wa_line(t, A, "okay so " + "I have been thinking about this all day and "
                           "the thing is " * 12))
# a notice with no "Sender:" — must not be glued to the previous bubble
lines.append("{}/{}/{}, 11:59 pm - Ira Mehta changed the subject to \"plans\"".format(t.day, t.month, t.year))

body = "\n".join(lines)
open(os.path.join(OUT, "WhatsApp Chat with Ira.txt"), "w", encoding="utf-8").write(body)
# overlapping backup: the first 70% of the same log
cut = int(len(lines) * 0.7)
open(os.path.join(OUT, "WhatsApp Chat with Ira (1).txt"), "w", encoding="utf-8").write("\n".join(lines[:cut]))

# ---- Instagram HTML --------------------------------------------------------
rows = []
t = datetime(2026, 3, 2, 21, 4)
for i in range(400):
    who = A if i % 2 else B
    txt = random.choice(OPEN if who == A else REPLY)
    stamp = t.strftime("%b %d, %Y, %-I:%M %p") if os.name != "nt" else t.strftime("%b %d, %Y, %I:%M %p")
    rows.append(
        '<div class="pam _3-95 _2ph- _a6-g">'
        '<div class="_3-95 _a6-p"><div><div></div>'
        '<div class="_2pim _a6-h _a6-i">{}</div>'
        '<div>{}</div></div></div>'
        '<div class="_3-94 _a6-o">{}</div></div>'.format(who, txt, stamp))
    t += timedelta(minutes=random.randint(2, 90))
open(os.path.join(OUT, "message_1.html"), "w", encoding="utf-8").write(
    '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><div class="_3a_u">'
    + "".join(rows) + "</div></body></html>")

# ---- Telegram HTML: joined messages + a service row ------------------------
rows = ['<div class="message service"><div class="body details">6 April 2026</div></div>']
t = datetime(2026, 4, 6, 18, 30)
last = None
for i in range(350):
    who = A if random.random() > 0.5 else B
    joined = (who == last)
    last = who
    txt = random.choice(OPEN if who == A else REPLY)
    rows.append(
        '<div class="message default clearfix{}">'
        '<div class="body">'
        '{}'
        '<div class="pull_right date details" title="{}">{}</div>'
        '<div class="text">{}</div>'
        '</div></div>'.format(
            " joined" if joined else "",
            "" if joined else '<div class="from_name">{}</div>'.format(who),
            t.strftime("%d.%m.%Y %H:%M:%S"), t.strftime("%H:%M"), txt))
    t += timedelta(minutes=random.randint(1, 70))
open(os.path.join(OUT, "messages.html"), "w", encoding="utf-8").write(
    '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><div class="history">'
    + "".join(rows) + "</div></body></html>")

# ---- Telegram JSON ---------------------------------------------------------
msgs = []
t = datetime(2026, 5, 1, 10, 0)
for i in range(120):
    who = A if i % 3 else B
    msgs.append({"id": i, "type": "message", "date": t.strftime("%Y-%m-%dT%H:%M:%S"),
                 "date_unixtime": str(int(t.timestamp())), "from": who,
                 "text": random.choice(OPEN if who == A else REPLY)})
    t += timedelta(minutes=random.randint(3, 120))
json.dump({"name": "chat", "messages": msgs},
          open(os.path.join(OUT, "result.json"), "w", encoding="utf-8"), ensure_ascii=False)

# ---- Instagram JSON with Meta mojibake ------------------------------------
msgs = []
t = datetime(2026, 6, 1, 12, 0)
for i in range(90):
    who = A if i % 2 else B
    txt = random.choice(REPLY)
    entry = {"sender_name": who.encode("utf-8").decode("latin-1"),
             "timestamp_ms": int(t.timestamp() * 1000),
             "content": txt.encode("utf-8").decode("latin-1")}
    if i % 17 == 3:   # Instagram ships shares as a structured object
        entry["share"] = {"link": "https://www.instagram.com/reel/C9aB%03dxYz/" % i,
                          "share_text": "this one is so you"}
    msgs.append(entry)
    t += timedelta(minutes=random.randint(5, 200))
json.dump({"participants": [{"name": A}, {"name": B}], "messages": msgs},
          open(os.path.join(OUT, "message_ig.json"), "w", encoding="utf-8"), ensure_ascii=False)

print("fixtures in", OUT)
for f in sorted(os.listdir(OUT)):
    print("  ", f, os.path.getsize(os.path.join(OUT, f)), "bytes")
