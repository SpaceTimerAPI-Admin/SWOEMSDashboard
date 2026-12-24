import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { getToken } from "../lib/auth";
import "./wrapped.css";

/**
 * SWOEMS Wrapped — a playable, story-style recap of the year.
 * Data: GET /api/wrapped (work orders + GroupMe, summarised server-side).
 * Controls: tap right / left, hold to pause, arrow keys, space to pause, Esc to leave.
 */

type Count = { label: string; count: number };
type Data = { team: any; me: any };

const SLIDE_MS = 7000;
const TAG_QUIPS: Record<string, string> = {
  Sound: "Somebody always needs a mic check.",
  Lighting: "Let there be light. Lots of it.",
  Video: "Screens on, all year long.",
  Rides: "Keeping the coasters rolling.",
  Misc: "A little bit of everything.",
};

function hourLabel(h: number | null | undefined) {
  if (h === null || h === undefined || !Number.isFinite(h)) return "";
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh} ${h < 12 ? "AM" : "PM"}`;
}
function dayLabel(d: string | null | undefined, withWeekday = true) {
  if (!d) return "";
  const [y, m, day] = d.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, day, 12));
  return dt.toLocaleDateString("en-US", {
    timeZone: "UTC", month: "short", day: "numeric",
    ...(withWeekday ? { weekday: "long" } : {}),
  });
}
function minutesLabel(m: number | null | undefined) {
  if (m === null || m === undefined) return "";
  if (m < 60) return `${Math.max(1, Math.round(m))} min`;
  const h = m / 60;
  if (h < 48) return `${h < 10 ? h.toFixed(1).replace(/\.0$/, "") : Math.round(h)} hrs`;
  return `${Math.round(h / 24)} days`;
}
const nf = new Intl.NumberFormat("en-US");

function useCountUp(target: number, ms = 1600, delay = 250) {
  const [v, setV] = useState(0);
  useEffect(() => {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduce || !target) { setV(target || 0); return; }
    let raf = 0;
    let start = 0;
    const t0 = window.setTimeout(() => {
      const step = (ts: number) => {
        if (!start) start = ts;
        const p = Math.min(1, (ts - start) / ms);
        const eased = 1 - Math.pow(1 - p, 3);
        setV(Math.round(target * eased));
        if (p < 1) raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    }, delay);
    return () => { window.clearTimeout(t0); cancelAnimationFrame(raf); };
  }, [target, ms, delay]);
  return v;
}

function Big({ n, suffix = "" }: { n: number; suffix?: string }) {
  const v = useCountUp(n);
  return <span className="wr-big">{nf.format(v)}{suffix}</span>;
}

function Bars({ items, highlight, vertical = true }: { items: Count[]; highlight?: string; vertical?: boolean }) {
  const max = Math.max(1, ...items.map((i) => i.count));
  if (vertical) {
    return (
      <div className="wr-vbars">
        {items.map((it, i) => (
          <div key={it.label + i} className={`wr-vbar${it.label === highlight ? " hot" : ""}`}>
            <div className="wr-vbar-n">{it.count || ""}</div>
            <div className="wr-vbar-fill" style={{ height: `${(it.count / max) * 100}%`, animationDelay: `${0.4 + i * 0.07}s` }} />
            <div className="wr-vbar-l">{it.label}</div>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="wr-hbars">
      {items.map((it, i) => (
        <div key={it.label + i} className="wr-hbar" style={{ animationDelay: `${0.5 + i * 0.18}s` }}>
          <div className="wr-hbar-top"><span className="wr-rank">{i + 1}</span><span className="wr-hbar-l">{it.label}</span><span className="wr-hbar-n">{nf.format(it.count)}</span></div>
          <div className="wr-hbar-track"><div className="wr-hbar-fill" style={{ width: `${(it.count / max) * 100}%`, animationDelay: `${0.7 + i * 0.18}s` }} /></div>
        </div>
      ))}
    </div>
  );
}

function Floaters({ chars }: { chars: string[] }) {
  const items = useMemo(() => Array.from({ length: 14 }, (_, i) => ({
    c: chars[i % Math.max(1, chars.length)] || "✨",
    left: (i * 37) % 100,
    delay: (i * 0.53) % 6,
    dur: 6 + ((i * 7) % 5),
    size: 18 + ((i * 11) % 22),
  })), [chars.join("")]);
  return (
    <div className="wr-floaters" aria-hidden>
      {items.map((it, i) => (
        <span key={i} style={{ left: `${it.left}%`, animationDelay: `${it.delay}s`, animationDuration: `${it.dur}s`, fontSize: it.size }}>{it.c}</span>
      ))}
    </div>
  );
}

function Confetti() {
  const pieces = useMemo(() => Array.from({ length: 60 }, (_, i) => ({
    left: (i * 61) % 100, delay: (i % 12) * 0.12, dur: 2.6 + (i % 5) * 0.4,
    hue: (i * 47) % 360, rot: (i * 33) % 360,
  })), []);
  return (
    <div className="wr-confetti" aria-hidden>
      {pieces.map((p, i) => (
        <i key={i} style={{ left: `${p.left}%`, animationDelay: `${p.delay}s`, animationDuration: `${p.dur}s`, background: `hsl(${p.hue} 90% 60%)`, transform: `rotate(${p.rot}deg)` }} />
      ))}
    </div>
  );
}

type Slide = { key: string; theme: string; ms?: number; render: () => React.ReactNode };

function buildSlides(d: Data, onReplay: () => void, onClose: () => void): Slide[] {
  const t = d.team;
  const w = t.work;
  const c = t.chat;
  const x = t.extras;
  const me = d.me || {};
  const year = t.year;
  const slides: Slide[] = [];

  slides.push({
    key: "intro", theme: "t-intro", ms: 5000, render: () => (
      <>
        <div className="wr-kicker wr-in d1">SWOEMS Wrapped</div>
        <h1 className="wr-h1 wr-pop d2">{year}</h1>
        <p className="wr-p wr-in d3">Hey {me.first_name || "there"}. It was a big year at the park.</p>
        <p className="wr-p small wr-in d4">Every work order and every GroupMe ping{t.first_day ? ` since ${dayLabel(t.first_day, false)}` : ""}, wrapped up.</p>
        <Floaters chars={["🔧", "💡", "🔊", "🎢", "📺", "🎄"]} />
      </>
    ),
  });

  slides.push({
    key: "total", theme: "t-blue", render: () => (
      <>
        <div className="wr-kicker wr-in d1">This year the team logged</div>
        <div className="wr-pop d2"><Big n={w.total} /></div>
        <div className="wr-h2 wr-in d3">work orders</div>
        <div className="wr-chips wr-in d4">
          <span className="wr-chip">✅ {nf.format(w.closed)} closed</span>
          {w.open > 0 && <span className="wr-chip">🛠️ {nf.format(w.open)} still open</span>}
          {w.projects > 0 && <span className="wr-chip">📐 {nf.format(w.projects)} projects</span>}
        </div>
      </>
    ),
  });

  if (w.busiest_month?.count) slides.push({
    key: "months", theme: "t-purple", render: () => (
      <>
        <div className="wr-kicker wr-in d1">The busiest month was</div>
        <h2 className="wr-h1 sm wr-pop d2">{w.busiest_month.full}</h2>
        <p className="wr-p wr-in d3">{nf.format(w.busiest_month.count)} work orders in one month.</p>
        <Bars items={w.months} highlight={w.busiest_month.label} />
      </>
    ),
  });

  if (w.tags?.length) slides.push({
    key: "tags", theme: "t-green", render: () => (
      <>
        <div className="wr-kicker wr-in d1">Your #1 category</div>
        <h2 className="wr-h1 sm wr-pop d2">{w.tags[0].label}</h2>
        <p className="wr-p wr-in d3">{nf.format(w.tags[0].count)} {w.tags[0].label.toLowerCase()} work orders. {TAG_QUIPS[w.tags[0].label] || "The team had it covered."}</p>
        <Bars items={w.tags} vertical={false} />
      </>
    ),
  });

  if (w.spots?.length) slides.push({
    key: "spots", theme: "t-orange", render: () => (
      <>
        <div className="wr-kicker wr-in d1">Top hotspot</div>
        <h2 className="wr-h1 xs wr-pop d2">{w.spots[0].label}</h2>
        <p className="wr-p wr-in d3">{w.spot_count} different spots called for help. These called the most.</p>
        <Bars items={w.spots} vertical={false} />
      </>
    ),
  });

  if (w.median_close_minutes !== null && w.median_close_minutes !== undefined) slides.push({
    key: "speed", theme: "t-pink", render: () => (
      <>
        <div className="wr-kicker wr-in d1">Speed run</div>
        <p className="wr-p wr-in d2">Half of all work orders were closed in under</p>
        <h2 className="wr-h1 wr-pop d3">{minutesLabel(w.median_close_minutes)}</h2>
        {w.on_time_pct !== null && (
          <div className="wr-ring wr-in d4" style={{ "--pct": w.on_time_pct } as any}>
            <div className="wr-ring-in"><b>{w.on_time_pct}%</b><span>closed on time</span></div>
          </div>
        )}
        <Floaters chars={["⚡", "⏱️", "💨"]} />
      </>
    ),
  });

  slides.push({
    key: "week", theme: "t-teal", render: () => (
      <>
        <div className="wr-kicker wr-in d1">Busiest day of the week</div>
        <h2 className="wr-h1 sm wr-pop d2">{w.busiest_weekday.label}s</h2>
        <p className="wr-p wr-in d3">Calls peaked around {hourLabel(w.peak_hour)}.{w.busiest_days?.count ? ` The wildest single day had ${w.busiest_days.count} work orders${w.busiest_days.tied > 1 ? ` (a ${w.busiest_days.tied}-way tie, including ${dayLabel(w.busiest_days.days[0], false)})` : `, on ${dayLabel(w.busiest_days.days[0])}`}.` : ""}</p>
        <Bars items={w.weekdays} highlight={w.busiest_weekday.label.slice(0, 3)} />
      </>
    ),
  });

  if (w.closers?.length) slides.push({
    key: "closers", theme: "t-gold", ms: 8000, render: () => (
      <>
        <div className="wr-kicker wr-in d1">The closers</div>
        <h2 className="wr-h2 wr-pop d2">Most work orders closed</h2>
        <div className="wr-podium">
          {w.closers.slice(0, 3).map((p: any, i: number) => (
            <div key={p.name} className={`wr-pod p${i + 1}`} style={{ animationDelay: `${0.6 + (2 - i) * 0.35}s` }}>
              <div className="wr-pod-name">{p.name}</div>
              <div className="wr-pod-n">{nf.format(p.count)}</div>
              <div className="wr-pod-block">{["🥇", "🥈", "🥉"][i]}</div>
            </div>
          ))}
        </div>
        {w.closers.length > 3 && (
          <div className="wr-rest wr-in d5">
            {w.closers.slice(3).map((p: any, i: number) => <span key={p.name}>{i + 4}. {p.name} · {p.count}</span>)}
          </div>
        )}
      </>
    ),
  });

  if (c.total > 0) {
    slides.push({
      key: "chat", theme: "t-indigo", render: () => (
        <>
          <div className="wr-kicker wr-in d1">Meanwhile, in GroupMe…</div>
          <div className="wr-pop d2"><Big n={c.total} /></div>
          <div className="wr-h2 wr-in d3">messages</div>
          <p className="wr-p wr-in d4">from {c.posters} people. {c.busiest_month?.full} was the chattiest month with {nf.format(c.busiest_month.count)}.</p>
          {c.busiest_day && <div className="wr-chips wr-in d5"><span className="wr-chip">🔥 Busiest day: {dayLabel(c.busiest_day.day)} · {c.busiest_day.count} messages</span></div>}
          <Floaters chars={["💬", "📣", "📸", "👀"]} />
        </>
      ),
    });

    if (c.top_posters?.length) slides.push({
      key: "posters", theme: "t-magenta", render: () => (
        <>
          <div className="wr-kicker wr-in d1">Top of the group chat</div>
          <h2 className="wr-h1 xs wr-pop d2">{c.top_posters[0].name}</h2>
          <p className="wr-p wr-in d3">{nf.format(c.top_posters[0].count)} messages. Never left anyone on read.</p>
          <Bars items={c.top_posters.map((p: any) => ({ label: p.name, count: p.count }))} vertical={false} />
        </>
      ),
    });

    if (c.top_words?.length) slides.push({
      key: "words", theme: "t-lime", ms: 8000, render: () => {
        const max = Math.max(...c.top_words.map((x: Count) => x.count));
        return (
          <>
            <div className="wr-kicker wr-in d1">The year in words</div>
            <h2 className="wr-h2 wr-pop d2">What the group talked about most</h2>
            <div className="wr-cloud">
              {c.top_words.map((x: Count, i: number) => (
                <span key={x.label} style={{ fontSize: `${16 + (x.count / max) * 30}px`, animationDelay: `${0.5 + i * 0.12}s` }}>{x.label}</span>
              ))}
            </div>
            {c.top_emoji?.length > 0 && (
              <div className="wr-emoji wr-in d5">
                {c.top_emoji.slice(0, 5).map((e: Count) => <span key={e.label}>{e.label}<small>{e.count}</small></span>)}
              </div>
            )}
          </>
        );
      },
    });

    slides.push({
      key: "vibe", theme: "t-red", render: () => (
        <>
          <div className="wr-kicker wr-in d1">Group chat vibe check</div>
          <div className="wr-grid">
            <div className="wr-stat wr-in d2"><b>{nf.format(c.photos)}</b><span>📸 photos shared</span></div>
            <div className="wr-stat wr-in d3"><b>{nf.format(c.questions)}</b><span>❓ questions asked</span></div>
            <div className="wr-stat wr-in d4"><b>{nf.format(c.thanks)}</b><span>🙏 thank-yous</span></div>
            <div className="wr-stat wr-in d5"><b>{nf.format(c.laughs)}</b><span>😂 laughs</span></div>
          </div>
          <p className="wr-p wr-in d6">Peak chat hour: {hourLabel(c.peak_hour)}. {c.busiest_weekday?.label}s were the loudest.</p>
        </>
      ),
    });
  }

  const extras = [
    x.xmas_total ? { n: x.xmas_fixed, l: `🎄 of ${nf.format(x.xmas_total)} Christmas tickets fixed` } : null,
    x.beo_events ? { n: x.beo_events, l: "🎪 events on the calendar" } : null,
    x.inventory_items ? { n: x.inventory_items, l: "🗂️ pieces of gear tracked" } : null,
    x.elijah_questions ? { n: x.elijah_questions, l: "🤖 questions asked to Elijah" } : null,
    c.bot_posts ? { n: c.bot_posts, l: "📣 EMS Bot posts" } : null,
    w.photos ? { n: w.photos, l: "📷 work order photos" } : null,
  ].filter(Boolean).slice(0, 4) as { n: number; l: string }[];
  if (extras.length) slides.push({
    key: "extras", theme: "t-forest", render: () => (
      <>
        <div className="wr-kicker wr-in d1">Also this year</div>
        <div className="wr-grid">
          {extras.map((e, i) => (
            <div key={e.l} className={`wr-stat wr-in d${i + 2}`}><b>{nf.format(e.n)}</b><span>{e.l}</span></div>
          ))}
        </div>
        <Floaters chars={["🎄", "❄️", "✨"]} />
      </>
    ),
  });

  if (me && (me.closed > 0 || me.messages > 0 || me.logged > 0)) slides.push({
    key: "you", theme: "t-you", ms: 8000, render: () => (
      <>
        <div className="wr-kicker wr-in d1">And you, {me.first_name}?</div>
        {me.closed > 0 ? (
          <>
            <div className="wr-pop d2"><Big n={me.closed} /></div>
            <div className="wr-h2 wr-in d3">work orders closed</div>
            {me.closer_rank && <p className="wr-p wr-in d4">That's #{me.closer_rank} on the team{me.closer_rank <= 3 ? ". Legend." : "."}</p>}
          </>
        ) : (
          <>
            <div className="wr-pop d2"><Big n={me.logged} /></div>
            <div className="wr-h2 wr-in d3">work orders logged</div>
          </>
        )}
        <div className="wr-chips wr-in d5">
          {me.top_tag && <span className="wr-chip">🎯 Your thing: {me.top_tag}</span>}
          {me.peak_hour !== null && me.closed > 0 && <span className="wr-chip">⏰ Most fixes around {hourLabel(me.peak_hour)}</span>}
          {me.logged > 0 && me.closed > 0 && <span className="wr-chip">📝 {nf.format(me.logged)} logged</span>}
          {me.messages > 0 && <span className="wr-chip">💬 {nf.format(me.messages)} GroupMe messages{me.poster_rank ? ` (#${me.poster_rank})` : ""}</span>}
        </div>
      </>
    ),
  });

  slides.push({
    key: "outro", theme: "t-outro", ms: 12000, render: () => (
      <>
        <Confetti />
        <div className="wr-kicker wr-in d1">That's a wrap on {year}</div>
        <div className="wr-card wr-pop d2">
          <div className="wr-card-title">SWOEMS Wrapped {year}</div>
          <div className="wr-card-row"><span>Work orders</span><b>{nf.format(w.total)}</b></div>
          <div className="wr-card-row"><span>Closed</span><b>{nf.format(w.closed)}</b></div>
          {w.tags?.[0] && <div className="wr-card-row"><span>Top category</span><b>{w.tags[0].label}</b></div>}
          {w.spots?.[0] && <div className="wr-card-row"><span>Top hotspot</span><b>{w.spots[0].label}</b></div>}
          {w.closers?.[0] && <div className="wr-card-row"><span>Top closer</span><b>{w.closers[0].name}</b></div>}
          {c.total > 0 && <div className="wr-card-row"><span>GroupMe messages</span><b>{nf.format(c.total)}</b></div>}
          <div className="wr-card-foot">Thanks for keeping the park running. 💙</div>
        </div>
        <div className="wr-actions wr-in d4">
          <button className="wr-btn" onClick={(e) => { e.stopPropagation(); onReplay(); }}>↺ Replay</button>
          <button className="wr-btn ghost" onClick={(e) => { e.stopPropagation(); onClose(); }}>Done</button>
        </div>
      </>
    ),
  });

  return slides;
}

export default function Wrapped() {
  const navigate = useNavigate();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const [idx, setIdx] = useState(0);
  const [paused, setPaused] = useState(false);
  const [run, setRun] = useState(0); // bumps to restart animations on replay
  const holdTimer = useRef<number | null>(null);
  const held = useRef(false);

  useEffect(() => {
    (async () => {
      try {
        const token = getToken();
        const res = await fetch("/api/wrapped?year=2026", { headers: token ? { Authorization: `Bearer ${token}` } : {} });
        const j = await res.json().catch(() => null);
        if (!res.ok || !j?.ok) throw new Error(j?.error || `Could not load the recap (${res.status})`);
        setData({ team: j.team, me: j.me });
      } catch (e: any) {
        setError(e?.message || "Could not load the recap");
      }
    })();
  }, []);

  const close = useCallback(() => navigate("/"), [navigate]);
  const replay = useCallback(() => { setIdx(0); setPaused(false); setRun((r) => r + 1); }, []);
  const slides = useMemo(() => (data ? buildSlides(data, replay, close) : []), [data, replay, close]);
  const last = slides.length - 1;

  const next = useCallback(() => setIdx((i) => Math.min(last, i + 1)), [last]);
  const prev = useCallback(() => setIdx((i) => Math.max(0, i - 1)), []);

  useEffect(() => {
    if (!started) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") next();
      else if (e.key === "ArrowLeft") prev();
      else if (e.key === " ") { e.preventDefault(); setPaused((p) => !p); }
      else if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [started, next, prev, close]);

  useEffect(() => {
    document.body.classList.add("wr-lock");
    return () => document.body.classList.remove("wr-lock");
  }, []);

  function onPointerDown() {
    held.current = false;
    holdTimer.current = window.setTimeout(() => { held.current = true; setPaused(true); }, 220);
  }
  function onPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (holdTimer.current) window.clearTimeout(holdTimer.current);
    if (held.current) { held.current = false; setPaused(false); return; }
    if ((e.target as HTMLElement).closest("button")) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (e.clientX - rect.left < rect.width * 0.3) prev(); else next();
  }

  if (!started) {
    return (
      <div className="wr-root t-intro">
        <div className="wr-start">
          <button className="wr-x" onClick={close} aria-label="Close">✕</button>
          <div className="wr-logo wr-pop d1">🎁</div>
          <div className="wr-kicker wr-in d2">SWOEMS</div>
          <h1 className="wr-h1 wr-pop d3">Wrapped 2026</h1>
          <p className="wr-p wr-in d4">Your team's year in work orders and GroupMe.</p>
          {error ? (
            <p className="wr-err">{error}</p>
          ) : (
            <button className="wr-btn play wr-in d5" disabled={!data} onClick={() => { setStarted(true); setIdx(0); }}>
              {data ? "▶ Play" : <span className="wr-spin" />}
            </button>
          )}
          <p className="wr-hint wr-in d6">Tap to skip ahead, tap the left side to go back, hold to pause.</p>
        </div>
      </div>
    );
  }

  const s = slides[idx];
  return (
    <div className={`wr-root ${s.theme}${paused ? " paused" : ""}`}>
      <div className="wr-bars">
        {slides.map((sl, i) => (
          <div key={sl.key} className="wr-seg">
            <div
              key={`${run}-${idx}-${i}`}
              className={`wr-seg-fill${i < idx ? " done" : i === idx ? " live" : ""}`}
              style={i === idx ? { animationDuration: `${sl.ms || SLIDE_MS}ms` } : undefined}
              onAnimationEnd={i === idx && i < last ? next : undefined}
            />
          </div>
        ))}
      </div>
      <div className="wr-top">
        <span className="wr-brand">SWOEMS Wrapped</span>
        <span>
          <button className="wr-icon" onClick={() => setPaused((p) => !p)} aria-label={paused ? "Play" : "Pause"}>{paused ? "▶" : "❚❚"}</button>
          <button className="wr-icon" onClick={close} aria-label="Close">✕</button>
        </span>
      </div>
      <div className="wr-stage" onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerCancel={() => holdTimer.current && window.clearTimeout(holdTimer.current)}>
        <div key={`${run}-${s.key}`} className="wr-slide">
          <div className="wr-blob b1" /><div className="wr-blob b2" /><div className="wr-blob b3" />
          <div className="wr-content">{s.render()}</div>
        </div>
      </div>
    </div>
  );
}
