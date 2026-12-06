#!/usr/bin/env python3
"""Build the local review presentation for the journeys build (Nov 2026).

    python3 tools/journeys/build_presentation.py docs/journeys_2026-11/presentation/manifest.json

Reads the manifest (frame + journeys → steps → screenshots, versions,
before/after, captions; connections; calls; rough; run), copies every image
into presentation/img/, and writes presentation/index.html: one self-contained
page (no CDN), readable offline.

Each step has a notes box and Keep / Change / Question buttons; a screen with
two versions gets a pick (one choice, like a radio button) where it first
appears. Each call has its own answers. Notes stay in the browser
(localStorage); "Download my notes" saves them as Markdown with readable
headings. "Open …" links sign in to the running local app as that persona
(needs LOCAL_DEV_LOGIN=1 on the local backend).

Local only: the screenshots show licensed content and index values, so this
page is not for publishing.
"""
import html
import json
import shutil
import sys
from pathlib import Path
from urllib.parse import quote

APP = "http://localhost:5173"


def esc(s):
    return html.escape(str(s or ""), quote=True)


class Images:
    def __init__(self, img_dir: Path):
        self.dir = img_dir
        self.seen = {}

    def __call__(self, src):
        if not src:
            return ""
        p = Path(src)
        if not p.is_absolute():
            p = Path("/home/alexis/costadvisor") / p
        if not p.exists():
            return ""
        if str(p) not in self.seen:
            name = f"{len(self.seen):03d}_{p.name}"
            shutil.copyfile(p, self.dir / name)
            self.seen[str(p)] = f"img/{name}"
        return self.seen[str(p)]


def login_link(email, path):
    return f"{APP}/auth/dev-login?email={quote(email)}&next={quote(path or '/home')}"


def figure(src, caption="", cls=""):
    if not src:
        return ""
    return (f'<figure class="{cls}"><a href="{src}" target="_blank" rel="noopener" title="Open full size">'
            f'<img src="{src}" loading="lazy" alt="{esc(caption)}"></a>'
            + (f"<figcaption>{esc(caption)}</figcaption>" if caption else "") + "</figure>")


def notes_box(key, title, chips=("Keep", "Change", "Question"), radio=None, placeholder="Your comment on this step…"):
    """chips: toggles that can combine. radio: [(group, [options])] one choice per group."""
    out = [f'<div class="notes" data-key="{esc(key)}" data-title="{esc(title)}"><div class="chips">']
    for c in chips:
        out.append(f'<button type="button" class="chip" data-v="{esc(c)}">{esc(c)}</button>')
    for group, opts in (radio or []):
        label = group[:1].upper() + group[1:]
        out.append(f'<span class="radio" data-group="{esc(group)}"><span class="rlabel">{esc(label)}:</span>')
        for o in opts:
            out.append(f'<button type="button" class="chip r" data-g="{esc(group)}" data-v="{esc(o)}">{esc(o)}</button>')
        out.append("</span>")
    out.append(f'</div><textarea placeholder="{esc(placeholder)}"></textarea></div>')
    return "".join(out)


def main(manifest_path: str):
    mpath = Path(manifest_path)
    m = json.loads(mpath.read_text())
    out_dir = mpath.parent
    img_dir = out_dir / "img"
    if img_dir.exists():
        shutil.rmtree(img_dir)
    img_dir.mkdir(parents=True)
    I = Images(img_dir)
    shown_before = set()   # a "before" picture is shown once
    picked_areas = {}      # version area -> where its pick lives

    def step_html(key, num_label, color, title, sees, nxt, shot, before, variants, rough, email, path, open_label, notes_title, note=""):
        # Versions: show them instead of the main picture (the main one is version A).
        media = []
        radio = []
        for v in variants or []:
            a, b = I(v.get("shot_a")), I(v.get("shot_b"))
            area = v["area"]
            first = area not in picked_areas
            if first:
                picked_areas[area] = notes_title
                radio.append((area, [f"A · {v.get('label_a', '')}", f"B · {v.get('label_b', '')}"]))
                where = ""
            else:
                where = f' <span class="muted">(pick it at “{esc(picked_areas[area])}”)</span>'
            media.append(f'<div class="variant"><div class="vhead">Two versions of <b>{esc(area)}</b>: {esc(v.get("note", ""))}{where}</div>'
                         f'<div class="pair">{figure(a, "A · " + v.get("label_a", ""), "va")}{figure(b, "B · " + v.get("label_b", ""), "vb")}</div></div>')
        if not variants:
            media.append(f'<div class="single">{figure(I(shot), "Now", "now")}</div>')
        bsrc = I(before)
        before_html = ""
        if bsrc and bsrc not in shown_before:
            shown_before.add(bsrc)
            before_html = f'<div class="beforethumb">{figure(bsrc, "Before: the same job in today’s app", "before")}</div>'
        rough_html = (f'<p class="rough"><b>Still rough:</b> {esc(rough)}</p>' if rough else "") + (f'<p class="muted note"><b>Note:</b> {esc(note)}</p>' if note else "")
        link = f'<a class="open" href="{esc(login_link(email, path))}" target="_blank">{esc(open_label)} →</a>' if email else ""
        num = f'<div class="stepno" style="--jc:{esc(color)}">{esc(num_label)}</div>' if num_label else ""
        return (f'<article class="step" id="{esc(key)}"><div class="steptext">{num}<h3>{esc(title)}</h3>'
                f'<p><b>What you see first:</b> {esc(sees)}</p>'
                + (f'<p class="next"><b>Next step:</b> {esc(nxt)}</p>' if nxt else "")
                + f'{rough_html}{link}{notes_box(key, notes_title, radio=radio)}{before_html}</div>'
                f'<div class="media">{"".join(media)}</div></article>')

    parts, nav = [], []

    # Intro
    extra = "".join(f"<p>{esc(p)}</p>" for p in m.get("intro", []))
    parts.append(f'<section id="intro" class="hero"><div class="eyebrow">{esc(m.get("date", ""))} · local build, nothing is live</div>'
                 f'<h1>{esc(m["title"])}</h1><p class="lead">{esc(m["lead"])}</p>{extra}'
                 f'<div class="howto"><b>How to use this page.</b> {esc(m.get("howto", ""))}</div></section>')
    nav.append(("intro", "Overview"))

    if m.get("journeys"):
        cards = "".join(
            f'<a class="jcard" href="#{esc(j["key"])}" style="--jc:{esc(j["color"])}"><span class="q">“{esc(j["in_their_words"])}”</span>'
            f'<span class="jn">Journey {j.get("n", "")} · {esc(j["name"])}</span><span class="who">{esc(j["persona_label"])}</span>'
            f'<span class="succ"><b>Success:</b> {esc(j["success"])}</span></a>' for j in m["journeys"])
        parts.append(f'<section id="three"><h2>The three journeys</h2><div class="jcards">{cards}</div></section>')
        nav.append(("three", "Journeys"))

    if m.get("frame"):
        items = []
        for k, f in enumerate(m["frame"], 1):
            items.append(step_html(f"frame-{k}", f"Shared {k}", "var(--accent)", f["title"], f.get("sees", f.get("caption", "")),
                                   f.get("next", ""), f.get("screenshot"), f.get("before"), f.get("variants", []), f.get("rough", ""),
                                   f.get("persona_email"), f.get("path"), f.get("open_label", "Open this screen in the app"),
                                   f"Shared screens · {k} · {f['title']}"))
        parts.append(f'<section id="frame"><h2>{esc(m.get("frame_title", "What every journey shares"))}</h2>'
                     f'<p class="sec-lead">{esc(m.get("frame_lead", ""))}</p>{"".join(items)}</section>')
        nav.append(("frame", m.get("frame_nav", "Shared screens")))

    for j in m.get("journeys", []):
        steps = "".join(step_html(f'{j["key"]}-{s["n"]}', f'Step {s["n"]}', j["color"], s["title"], s["sees"], s.get("next", ""),
                                  s.get("screenshot"), s.get("before"), s.get("variants", []), s.get("rough", ""),
                                  s.get("persona_email") or j["persona_email"], s.get("path"), "Open this step in the app",
                                  f'{j["name"]} · Step {s["n"]} · {s["title"]}', s.get("note", "")) for s in j["steps"])
        persona = f'<a class="open big" href="{esc(login_link(j["persona_email"], "/home"))}" target="_blank">Open the app as {esc(j["persona_label"])} →</a>'
        parts.append(
            f'<section id="{esc(j["key"])}" class="journey" style="--jc:{esc(j["color"])}"><div class="jhead"><div class="eyebrow">Journey {j.get("n", "")}</div>'
            f'<h2>{esc(j["name"])}</h2><p class="q">“{esc(j["in_their_words"])}”</p><p class="sec-lead">{esc(j["summary"])}</p>{persona}</div>'
            f"{steps}</section>")
        nav.append((j["key"], j.get("nav", j["name"])))

    if m.get("connections"):
        rows = "".join(f"<tr><td>{esc(c['from'])}</td><td>{esc(c['to'])}</td><td>{esc(c['how'])}</td></tr>" for c in m["connections"])
        parts.append(f'<section id="joins"><h2>How the journeys feed each other</h2><table><thead><tr><th>From</th><th>To</th><th>What happens</th></tr></thead><tbody>{rows}</tbody></table></section>')
        nav.append(("joins", "Connections"))
    if m.get("decisions"):
        items = []
        for k, d in enumerate(m["decisions"], 1):
            opts = d.get("options") or []
            box = notes_box(f"call-{k}", f"Your call {k} · {d['q']}", chips=(), radio=[("Answer", opts)] if opts else None,
                            placeholder="Your answer…")
            items.append(f'<li><b>{esc(d["q"])}</b> {esc(d.get("context", ""))}{box}</li>')
        parts.append(f'<section id="decisions"><h2>Your calls</h2><ol class="decisions">{"".join(items)}</ol></section>')
        nav.append(("decisions", "Your calls"))
    if m.get("rough"):
        parts.append(f'<section id="rough"><h2>{esc(m.get("rough_title", "Still rough or not built"))}</h2><ul>'
                     + "".join(f"<li>{esc(r)}</li>" for r in m["rough"]) + "</ul></section>")
        nav.append(("rough", "Still rough"))
    if m.get("run"):
        parts.append(f'<section id="run"><h2>Try it yourself</h2>{"".join(f"<p>{esc(p)}</p>" for p in m["run"]["text"])}'
                     f'<pre>{esc(m["run"]["commands"])}</pre></section>')
        nav.append(("run", "Try it"))

    navhtml = "".join(f'<a href="#{esc(k)}">{esc(t)}</a>' for k, t in nav)
    page = TEMPLATE.replace("{{TITLE}}", esc(m["title"])).replace("{{NAV}}", navhtml).replace("{{BODY}}", "\n".join(parts))
    (out_dir / "index.html").write_text(page)
    print(f"wrote {out_dir / 'index.html'} with {len(I.seen)} images")


TEMPLATE = r"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{{TITLE}}</title>
<style>
:root{--bg:#0a0c10;--surface:#12151c;--surface2:#1a1e2a;--border:#262d42;--accent:#4fffb0;--accent2:#ff6b6b;--accent3:#ffd166;--accent4:#74b9ff;--text:#e4e7f0;--text2:#b9c0d4;--muted:#7b84a6}
@media (prefers-color-scheme: light){:root:not([data-theme="dark"]){--bg:#f6f7f9;--surface:#fff;--surface2:#f0f1f5;--border:#d6dae3;--accent:#0a7c42;--accent2:#c0392b;--accent3:#9a6a00;--accent4:#2a6ebf;--text:#15171c;--text2:#3a4050;--muted:#6f7588}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif}
header.top{position:sticky;top:0;z-index:10;display:flex;gap:10px;align-items:center;padding:8px 16px;background:color-mix(in srgb,var(--surface) 94%,transparent);backdrop-filter:blur(10px);border-bottom:1px solid var(--border)}
header.top .brand{font-weight:800;color:var(--accent);white-space:nowrap;flex:none}
header.top nav{display:flex;flex:1;min-width:0;overflow-x:auto;gap:2px}
header.top nav a{color:var(--text2);text-decoration:none;font-size:13px;padding:6px 9px;border-radius:8px;white-space:nowrap}
header.top nav a:hover{background:var(--surface2);color:var(--text)}
header.top .dl{flex:none;white-space:nowrap;background:var(--accent);color:#06140d;border:0;border-radius:8px;padding:8px 12px;font-weight:700;cursor:pointer}
section,article{scroll-margin-top:64px}
main{max-width:1320px;margin:0 auto;padding:24px 20px 80px}
section{margin:48px 0}h1{font-size:40px;line-height:1.1;margin:8px 0 12px;letter-spacing:-.5px}h2{font-size:28px;margin:0 0 8px}h3{font-size:18px;margin:4px 0 8px}
.eyebrow{font-size:12px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--accent)}
.lead{font-size:18px;color:var(--text2);max-width:75ch}.sec-lead{color:var(--text2);max-width:80ch}.muted{color:var(--muted)}.note{font-size:14px}
.howto{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:14px 16px;margin-top:16px;color:var(--text2);font-size:14px}
.jcards{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}
.jcard{display:flex;flex-direction:column;gap:8px;text-decoration:none;color:var(--text);background:var(--surface);border:1px solid var(--border);border-top:3px solid var(--jc);border-radius:14px;padding:18px}
.jcard .q{font-size:19px;font-weight:700}.jcard .jn{color:var(--jc);font-weight:700;font-size:13px;text-transform:uppercase;letter-spacing:.8px}.jcard .who,.jcard .succ{color:var(--text2);font-size:14px}
.journey .jhead{border-left:4px solid var(--jc);padding-left:16px;margin-bottom:18px}.journey .q{font-size:20px;font-weight:700;margin:0 0 6px}
.step{display:grid;grid-template-columns:minmax(260px,320px) minmax(0,1fr);gap:20px;align-items:start;background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:18px;margin:16px 0}
.stepno{display:inline-block;font-size:12px;font-weight:800;color:var(--jc);border:1px solid var(--jc);border-radius:999px;padding:2px 10px}
.next{color:var(--text)}.rough{color:var(--accent3);font-size:14px}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:12px}.single figure{margin:0}
figure{margin:0;background:var(--surface2);border:1px solid var(--border);border-radius:10px;overflow:hidden}
figure img{display:block;width:100%;height:auto}
.single figure img{max-height:1100px;object-fit:cover;object-position:top}
.pair figure img{max-height:900px;object-fit:cover;object-position:top}
figcaption{font-size:12px;color:var(--muted);padding:6px 10px;border-top:1px solid var(--border)}
.beforethumb{margin-top:14px}.beforethumb figure{opacity:.9}.beforethumb img{max-height:260px;object-fit:cover;object-position:top}
.variant+.variant{margin-top:16px}.vhead{font-size:13px;color:var(--text2);margin:0 0 8px}
a.open{display:inline-block;margin:6px 0 10px;color:var(--accent);font-weight:700;text-decoration:none;font-size:14px}a.open.big{font-size:15px}
.notes{margin-top:8px}.chips{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:6px;align-items:center}
.radio{display:flex;flex-wrap:wrap;gap:6px;align-items:center;width:100%}.rlabel{font-size:12px;color:var(--muted)}
.chip{background:var(--surface2);border:1px solid var(--border);color:var(--text2);border-radius:999px;padding:4px 10px;font-size:12px;cursor:pointer}
.chip.on{border-color:var(--accent);color:var(--accent);font-weight:700}
textarea{width:100%;min-height:64px;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:10px;padding:8px 10px;font:inherit;font-size:14px}
table{width:100%;border-collapse:collapse;background:var(--surface);border:1px solid var(--border);border-radius:12px;overflow:hidden}
th,td{text-align:left;padding:10px 12px;border-bottom:1px solid var(--border);font-size:14px;vertical-align:top}th{color:var(--muted);font-size:12px;text-transform:uppercase;letter-spacing:.6px}
ol.decisions li,#rough li{margin:12px 0}pre{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:12px;overflow:auto;font-size:13px}
@media (max-width:900px){.jcards{grid-template-columns:1fr}.step{grid-template-columns:1fr}.pair{grid-template-columns:1fr}h1{font-size:30px}}
</style></head>
<body><header class="top"><span class="brand">Journeys · review</span><nav>{{NAV}}</nav><button class="dl" id="dl">Download my notes</button></header>
<main>{{BODY}}</main>
<script>
(function(){
  var K='journeys-review-notes-v2', store={};
  try{store=JSON.parse(localStorage.getItem(K)||'{}')}catch(e){store={}}
  function save(){try{localStorage.setItem(K,JSON.stringify(store))}catch(e){}}
  function rec(k){store[k]=store[k]||{chips:[],radio:{},text:''};store[k].radio=store[k].radio||{};store[k].chips=store[k].chips||[];return store[k]}
  document.querySelectorAll('.notes').forEach(function(n){
    var k=n.dataset.key, s=store[k]||{chips:[],radio:{},text:''};
    var ta=n.querySelector('textarea'); ta.value=s.text||'';
    ta.addEventListener('input',function(){rec(k).text=ta.value;save()});
    n.querySelectorAll('.chip').forEach(function(c){
      var g=c.dataset.g;
      if(g){ if((s.radio||{})[g]===c.dataset.v)c.classList.add('on');
        c.addEventListener('click',function(){var r=rec(k);var on=r.radio[g]===c.dataset.v;
          n.querySelectorAll('.chip[data-g="'+g.replace(/"/g,'\\"')+'"]').forEach(function(x){x.classList.remove('on')});
          if(on){delete r.radio[g]}else{r.radio[g]=c.dataset.v;c.classList.add('on')} save()});
      } else { if((s.chips||[]).indexOf(c.dataset.v)>=0)c.classList.add('on');
        c.addEventListener('click',function(){var r=rec(k);var i=r.chips.indexOf(c.dataset.v);if(i>=0){r.chips.splice(i,1);c.classList.remove('on')}else{r.chips.push(c.dataset.v);c.classList.add('on')}save()});
      }
    });
  });
  document.getElementById('dl').addEventListener('click',function(){
    var out=['# Journeys review notes',''];
    document.querySelectorAll('.notes').forEach(function(n){
      var s=store[n.dataset.key];if(!s)return;var radio=s.radio||{};var picks=Object.keys(radio).map(function(g){return g+': '+radio[g]});
      if(!s.text&&!(s.chips||[]).length&&!picks.length)return;
      out.push('## '+n.dataset.title);var tags=(s.chips||[]).concat(picks);if(tags.length)out.push('**'+tags.join(' · ')+'**');if(s.text)out.push(s.text);out.push('');
    });
    var b=new Blob([out.join('\n')],{type:'text/markdown'});var a=document.createElement('a');a.href=URL.createObjectURL(b);a.download='journeys-review-notes.md';a.click();
  });
})();
</script></body></html>
"""

if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "docs/journeys_2026-11/presentation/manifest.json")
