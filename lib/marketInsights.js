// Turns the day's market data into plain-English takeaways for /market-today.
//
// Everything here is rules over the numbers: how big a move was relative to a
// normal day, streaks, distance from the 52-week high, which sectors led, what
// it means in dollars. It describes what happened and how unusual it was. It
// never guesses at why (that would need a news source), so nothing here can
// invent a cause.
//
// Pure functions, no fetching. Inputs are the shapes from lib/marketData.js
// and lib/fredRates.js; any missing series just drops the takeaways that need it.

const ORDINAL = ["", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
const ordinal = (n) => ORDINAL[n] ?? `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
const EXAMPLE_LOAN = 400000;
const EXAMPLE_BALANCE = 10000;

// ---------- formatting ----------

export function fmtNum(v, d = 2) {
  if (v == null || !Number.isFinite(v)) return "—";
  return new Intl.NumberFormat("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }).format(v).replace(/^-/, "−");
}

export function fmtUsd(v, d = 0) {
  if (v == null || !Number.isFinite(v)) return "—";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: d, maximumFractionDigits: d }).format(v);
}

export function fmtSignedUsd(v) {
  if (v == null || !Number.isFinite(v)) return "—";
  const r = Math.round(v);
  return `${r > 0 ? "+" : r < 0 ? "−" : ""}${fmtUsd(Math.abs(r))}`;
}

export function fmtPct(v, d = 2) {
  if (v == null || !Number.isFinite(v)) return "—";
  const r = Number(v.toFixed(d));
  return `${r > 0 ? "+" : r < 0 ? "−" : ""}${Math.abs(r).toFixed(d)}%`;
}

// Unsigned, for use after a verb ("fell 0.17%").
export function fmtPctAbs(v, d = 2) {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${Math.abs(v).toFixed(d)}%`;
}

export function fmtBp(v) {
  if (v == null || !Number.isFinite(v)) return "—";
  const r = Math.round(v);
  return `${r > 0 ? "+" : r < 0 ? "−" : ""}${Math.abs(r)} bp`;
}

// A series' move in its own unit: % for prices, basis points for yields.
export function fmtMove(s, v) {
  return s.kind === "yield" ? fmtBp(v) : fmtPct(v);
}

export function fmtLevel(s) {
  if (s.kind === "yield") return `${fmtNum(s.last, 2)}%`;
  if (s.currency) return fmtUsd(s.last, s.last < 100 ? 2 : 0);
  return fmtNum(s.last, 2);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function shortDate(key, refKey) {
  const [y, m, d] = key.split("-").map(Number);
  const sameYear = refKey && refKey.slice(0, 4) === key.slice(0, 4);
  return `${MONTHS[m - 1]} ${d}${sameYear ? "" : `, ${y}`}`;
}

function monthlyPayment(principal, ratePct, years = 30) {
  const r = ratePct / 100 / 12, n = years * 12;
  return principal * (r * (1 + r) ** n) / ((1 + r) ** n - 1);
}

const abs = Math.abs;
const countOf = (n, total) => (n === total ? `All ${total}` : `${n} of ${total}`);
const upDown = (v, d = 1) => `${v >= 0 ? "up" : "down"} ${abs(v).toFixed(d)}%`;

// ---------- building blocks ----------

// How the S&P's day compares with every other day in the past year. That's a
// trailing 12 months of daily moves (movePercentile), not the calendar year.
export function typicality(s) {
  const p = s.movePercentile;
  if (p == null) return "";
  if (p < 0.35) return `a quieter day than ${Math.round((1 - p) * 100)}% of sessions in the past year`;
  if (p < 0.8) return "a fairly typical move";
  if (p < 0.95) return `a bigger move than ${Math.round(p * 100)}% of days in the past year`;
  return "one of the biggest moves of the past year";
}

function sizeOf(z) {
  const a = abs(z ?? 0);
  if (a < 0.35) return 0;
  if (a < 1) return 1;
  if (a < 2) return 2;
  if (a < 3) return 3;
  return 4;
}

function stocksPhrase(spx) {
  const size = sizeOf(spx.z);
  const up = spx.move >= 0;
  const verbs = up ? ["hold steady", "edge higher", "rise", "rally", "surge"] : ["hold steady", "edge lower", "fall", "slide", "plunge"];
  let phrase = `Stocks ${verbs[size]}`;
  if (size > 0 && abs(spx.streak) >= 3 && abs(spx.streak) <= 10) phrase += ` for a ${ORDINAL[abs(spx.streak)]} straight day`;
  return phrase;
}

const isFlat = (v) => Math.round(v * 100) === 0;

// "fell 0.42%", or just "was flat" when the move rounds to 0.00%.
function moveWords(v, open, bold = false) {
  const words = verb(v, open);
  if (isFlat(v)) return words;
  return bold ? `${words} **${fmtPctAbs(v)}**` : `${words} ${fmtPctAbs(v)}`;
}

function verb(v, open, { up = "rose", down = "fell", flat = "was flat", upNow = "is up", downNow = "is down", flatNow = "is flat" } = {}) {
  if (isFlat(v)) return open ? flatNow : flat;
  if (open) return v > 0 ? upNow : downNow;
  return v > 0 ? up : down;
}

// ---------- signal generators ----------
// Each returns null or { id, score, kicker, title, body, clause?, connector?, link? }.
// score ~ how notable it is today; the top few become "What stands out".

function spxMoveSignal(spx) {
  if (!spx || spx.z == null) return null;
  const az = abs(spx.z);
  if (az < 1.5 && !(spx.movePercentile >= 0.9)) return null;
  const kind = spx.move < 0 ? "drop" : "gain";
  const since = spx.lastComparable ? `since ${shortDate(spx.lastComparable, spx.date)}` : "in the past year";
  return {
    id: "spx-move",
    score: 20 + az * 20,
    kicker: "Stocks",
    title: `The S&P 500's biggest one-day ${kind} ${since}`,
    body: `A ${fmtPct(spx.move)} day is about ${az.toFixed(1)}× the typical daily swing of ±${fmtNum(spx.sd, 1)}%. Big days tend to cluster, so volatility often stays elevated for a while — but single days rarely change the long-term picture.`,
    headlineTail: `, the biggest ${kind} ${since}`,
  };
}

function highLowSignal(s, name, id) {
  if (!s || s.fromHigh == null) return null;
  const hiDate = shortDate(s.high52Date, s.date);
  if (s.isNewHigh) {
    return {
      id, type: "high", score: 55, kicker: "Stocks",
      title: `${name} sets a new 52-week high`,
      body: `It's ${upDown(s.chgYtd)} this year and ${upDown(s.chg1y)} over the past 12 months. Highs tend to cluster in rising markets, so a new high on its own isn't a warning sign.`,
      clause: `the ${name} hits a 52-week high`, connector: "as",
    };
  }
  const dd = s.fromHigh;
  if (dd <= -20) {
    return {
      id, type: "bear", score: 80, kicker: "Stocks",
      title: `${name} is in a bear market`,
      body: `It's ${abs(dd).toFixed(1)}% below its ${hiDate} high. A 20%+ decline is the usual definition of a bear market. Historically they've been painful but temporary for diversified, long-term investors.`,
      clause: `the ${name} in bear-market territory`, connector: "with",
      link: { href: "/tools/compound-interest-calculator", text: "See what staying invested looks like" },
    };
  }
  if (dd <= -10) {
    return {
      id, type: "correction", score: 65, kicker: "Stocks",
      title: `${name} is in correction territory`,
      body: `It's ${abs(dd).toFixed(1)}% below its ${hiDate} high. A drop of 10% or more is called a correction. They've historically come along about once every year or two.`,
      clause: `the ${name} in correction territory`, connector: "with",
    };
  }
  if (dd <= -5) {
    return {
      id, type: "pullback", score: 28, kicker: "Stocks",
      title: `${name} is ${abs(dd).toFixed(1)}% below its high`,
      body: `The high was on ${hiDate}. Pullbacks of 5–10% are common and happen a few times in a typical year.`,
    };
  }
  if (dd > -1) {
    return {
      id, type: "near-high", score: 22, kicker: "Stocks",
      title: `${name} is within 1% of its 52-week high`,
      body: `It's ${abs(dd).toFixed(2)}% below the ${hiDate} high and ${upDown(s.chgYtd)} this year.`,
    };
  }
  return null;
}

export function streakSignal(s, name, id) {
  if (!s || abs(s.streak) < 3) return null;
  const n = abs(s.streak);
  const rising = s.streak > 0;
  const dir = rising ? "up" : "down";
  const score = 10 * n - 5;
  const caveat = "Streaks feel meaningful, but they have little power to predict the next day's move.";
  if (!s.sessionOpen) {
    return { id, score, kicker: "Stocks", title: `${name} ${dir} ${n} days in a row`, body: `That's ${fmtPct(s.streakMove, 1)} over the run. ${caveat}` };
  }
  // Mid-session today's bar isn't a finished day. At 11 AM on Nov 19, 2026 the
  // card said "down 6 days in a row" when 5 sessions had closed lower.
  const closed = `It ${rising ? "rose" : "fell"} ${n - 1} sessions in a row through ${shortDate(s.prevDate, s.date)} (${fmtPct(s.streakPriorMove, 1)})`;
  if (isFlat(s.move)) {
    if (n - 1 < 3) return null;
    return { id, score: score - 10, kicker: "Stocks", title: `${name} ${dir} ${n - 1} days in a row`, body: `${closed} and is flat so far today. ${caveat}` };
  }
  return {
    id, score, kicker: "Stocks",
    title: `${name} on track for a ${ordinal(n)} straight ${rising ? "gain" : "loss"}`,
    body: `${closed} and is ${dir} another ${fmtPctAbs(s.move)} so far today. ${caveat}`,
  };
}

export function yieldSignal(t10, mortgageRate) {
  if (!t10) return null;
  const candidates = [];
  if (t10.isNewHigh) candidates.push({ score: 60, title: "10-year Treasury yield hits a 52-week high", clause: "the 10-year yield hits a one-year high" });
  if (t10.isNewLow) candidates.push({ score: 55, title: "10-year Treasury yield falls to a 52-week low", clause: "the 10-year yield falls to a one-year low" });
  if (t10.z != null && abs(t10.z) >= 1.5) {
    candidates.push({
      score: 20 + abs(t10.z) * 15,
      title: `Treasury yields ${t10.move > 0 ? "jump" : "drop"} ${abs(Math.round(t10.move))} basis points`,
      clause: `Treasury yields ${t10.move > 0 ? "jump" : "drop"}`,
    });
  }
  if (t10.chg1m != null && abs(t10.chg1m) >= 25) {
    // "Keep falling" has to be true today too. A move against the month's trend
    // is only a "bounce" if it's at least a typical day's size (a 2 bp uptick
    // is half of one); anything smaller leaves the clause out.
    const up = t10.chg1m > 0;
    const today = Math.round(t10.move);
    candidates.push({
      score: 30 + (abs(t10.chg1m) - 25) * 0.8,
      title: `10-year yield ${up ? "up" : "down"} ${abs(Math.round(t10.chg1m))} basis points in a month`,
      clause: today !== 0 && today > 0 === up ? `bond yields keep ${up ? "climbing" : "falling"}`
        : t10.z != null && abs(t10.z) >= 1 ? `bond yields ${up ? "dip" : "bounce"} after a month-long ${up ? "climb" : "slide"}`
        : undefined,
    });
  }
  if (!candidates.length) return null;
  const best = candidates.sort((a, b) => b.score - a.score)[0];
  const step = mortgageRate ? monthlyPayment(EXAMPLE_LOAN, mortgageRate + 0.25) - monthlyPayment(EXAMPLE_LOAN, mortgageRate) : null;
  const monthCtx = t10.chg1m != null && !best.title.includes("month") ? ` It's ${t10.chg1m >= 0 ? "up" : "down"} ${abs(Math.round(t10.chg1m))} bp over the past month.` : "";
  // Mid-session, today isn't a finished session yet (same rule as streakSignal).
  const streakCtx = abs(t10.streak) < 4 ? ""
    : !t10.sessionOpen ? ` It has ${t10.streak > 0 ? "risen" : "fallen"} ${abs(t10.streak)} sessions in a row.`
    : ` It ${t10.streak > 0 ? "rose" : "fell"} ${abs(t10.streak) - 1} sessions in a row before today${Math.round(t10.move) !== 0 ? ` and is ${t10.streak > 0 ? "higher" : "lower"} again so far` : ""}.`;
  return {
    id: "t10", kicker: "Rates", ...best,
    connector: "as",
    body: `The 10-year is at ${fmtNum(t10.last, 2)}%.${monthCtx}${streakCtx} Mortgage rates tend to follow it${step ? `: on a ${fmtUsd(EXAMPLE_LOAN)} 30-year loan, each 0.25-point move in the rate changes the payment by about ${fmtUsd(step)} a month` : ""}.`,
    link: { href: "/tools/mortgage-calculator", text: "Run your mortgage numbers" },
  };
}

function vixSignal(vix) {
  if (!vix) return null;
  const lvl = vix.last;
  const jump = vix.changePct;
  const explain = "The VIX tracks how much turbulence options traders expect over the next 30 days. Its long-run average is around 19–20.";
  if (lvl >= 30) return { id: "vix", score: 75, kicker: "Sentiment", title: `Fear gauge above 30 (${fmtNum(lvl, 1)})`, body: `${explain} Readings above 30 have historically lined up with sharp, fast-moving markets.`, clause: "the fear gauge tops 30", connector: "as" };
  if (jump >= 15 && lvl >= 18) return { id: "vix", score: 45, kicker: "Sentiment", title: `Fear gauge jumps ${Math.round(jump)}% to ${fmtNum(lvl, 1)}`, body: `${explain} A sudden jump means investors are paying up for protection.`, clause: "the fear gauge jumps", connector: "as" };
  if (lvl >= 22) return { id: "vix", score: 40, kicker: "Sentiment", title: `Fear gauge elevated at ${fmtNum(lvl, 1)}`, body: `${explain} Above the low 20s, investors are bracing for bigger swings than usual.` };
  if (jump <= -15 && lvl < 22) return { id: "vix", score: 25, kicker: "Sentiment", title: `Fear gauge drops ${Math.round(abs(jump))}%`, body: `${explain} At ${fmtNum(lvl, 1)}, traders expect a calmer stretch.` };
  if (lvl <= 13) return { id: "vix", score: 20, kicker: "Sentiment", title: `Markets unusually calm (VIX ${fmtNum(lvl, 1)})`, body: `${explain} Very low readings mean investors expect smooth sailing, which can make surprises land harder.` };
  return null;
}

export function sectorRead(sectors, spx) {
  if (!sectors || sectors.length < 8) return null;
  const sorted = [...sectors].sort((a, b) => b.move - a.move);
  const up = sectors.filter((s) => s.move > 0).length;
  const offense = sectors.filter((s) => s.group === "growth" || s.group === "cyclical");
  const defense = sectors.filter((s) => s.group === "defensive");
  const avg = (xs) => (xs.length ? xs.reduce((a, s) => a + s.move, 0) / xs.length : 0);
  const median = (xs) => {
    if (!xs.length) return 0;
    const v = xs.map((s) => s.move).sort((a, b) => a - b), mid = v.length >> 1;
    return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
  };
  const avgO = avg(offense), avgD = avg(defense);
  const tilt = avgO - avgD;
  // One outlier can swing an average: energy down 5% on an oil plunge made a day
  // led by consumer discretionary read as "defense". A theme also needs the
  // typical (median) sector on each side to agree.
  const typicalTilt = median(offense) - median(defense);
  // Credit only the sectors that actually beat the other side's average, so a
  // group-level win never names a member that fell behind (e.g. utilities down
  // on a day health care and staples carried the defensive group). And only
  // sectors that rose: a sector that fell 0.27% didn't "lead" anything.
  const ledBy = (winners, bar) => winners.filter((s) => s.move > 0 && s.move > bar).sort((a, b) => b.move - a.move).slice(0, 2);
  const names = (xs) => xs.map((s) => `${s.label.toLowerCase()} (${fmtPct(s.move)})`).join(" and ");
  const led = (xs) => (xs.length ? `, led by ${names(xs)}` : "");
  // "while only technology (+0.89%) rose" when those are the day's only risers.
  const alsoRose = (xs) => (xs.length ? `, while ${xs.length === up ? "only " : ""}${names(xs)} rose` : "");
  const vs = (a, b) => `(${fmtPct(a)} vs. ${fmtPct(b)} on average)`;
  const leader = sorted[0], laggard = sorted[sorted.length - 1];
  const n = sectors.length;
  const broadUp = up >= n - 1 && spx && spx.move > 0;
  const broadDown = up <= 1 && spx && spx.move < 0;
  const rally = () => ["A broad rally", `${countOf(up, n)} sectors rose. When nearly everything moves together, it's usually about the overall market mood rather than any one industry.`];
  const selloff = () => ["A broad selloff", `${countOf(n - up, n)} sectors fell. When nearly everything drops together, it's usually about the overall market mood rather than any one industry.`];
  let theme, themeBody, themeLeaders = [], tilted = null;
  if (broadUp && spx.move > 0.3) {
    [theme, themeBody] = rally();
  } else if (broadDown && spx.move < -0.3) {
    [theme, themeBody] = selloff();
  } else if (tilt <= -0.6 && typicalTilt <= -0.6) {
    tilted = "defense";
    themeLeaders = ledBy(defense, avgO);
    // "Money moving toward steadier businesses" needs defensive sectors to have
    // risen while the rest fell. If both sides fell, defense only fell less. If
    // both rose, "caution" would contradict a day when nearly everything rose.
    if (avgD <= 0) {
      theme = "Investors played defense"; themeBody = `Defensive sectors held up better than growth and economically sensitive ones ${vs(avgD, avgO)}${alsoRose(themeLeaders)}.`;
    } else if (avgO >= 0) {
      theme = "Defensive sectors led"; themeBody = `Defensive sectors rose more than growth and economically sensitive ones ${vs(avgD, avgO)}${led(themeLeaders)}.`;
    } else {
      theme = "Investors played defense"; themeBody = `Defensive sectors beat growth and economically sensitive ones by ${abs(tilt).toFixed(1)} points on average${led(themeLeaders)}. Money moving toward steadier businesses usually signals caution.`;
    }
  } else if (tilt >= 0.6 && typicalTilt >= 0.6) {
    tilted = "offense";
    themeLeaders = ledBy(offense, avgD);
    // "Risk-on" and "confidence about the economy" need the risk side to have
    // actually risen. Nov 19, 2026 read "Risk-on … led by technology (+0.89%) and
    // communication services (−0.27%)" with 10 of 11 sectors down: growth and
    // cyclicals had only fallen less than defensive sectors.
    if (avgO <= 0) {
      theme = "Defensive sectors lagged"; themeBody = `Growth and economically sensitive sectors held up better than defensive ones ${vs(avgO, avgD)}${alsoRose(themeLeaders)}.`;
    } else {
      theme = "Risk-on"; themeBody = `Growth and economically sensitive sectors beat defensive ones by ${tilt.toFixed(1)} points on average${led(themeLeaders)}. That usually reflects confidence about the economy.`;
    }
  } else if (broadUp && median(sectors) > 0.3) {
    // The S&P is cap-weighted, so one big sector can leave it nearly flat on a
    // day when almost every sector moved the same way. With no tilt to explain
    // that, the typical sector's move decides whether it was broad.
    [theme, themeBody] = rally();
  } else if (broadDown && median(sectors) < -0.3) {
    [theme, themeBody] = selloff();
  } else {
    theme = "No clear theme"; themeBody = `${up} of ${n} sectors rose and there was no strong tilt toward either growth or defensive sectors.`;
  }
  const namesLeaders = themeLeaders.length > 0;
  return { sorted, up, total: n, leader, laggard, tilt, tilted, spread: leader.move - laggard.move, theme, themeBody, themeLeaders, namesLeaders };
}

function sectorSignal(read) {
  if (!read) return null;
  let score = 0;
  if (read.theme === "A broad rally" || read.theme === "A broad selloff") score = 35;
  else if (abs(read.tilt) >= 1) score = 40;
  else if (abs(read.tilt) >= 0.6) score = 26;
  if (read.spread >= 2.5) score = Math.max(score, 22 + (read.spread - 2.5) * 6);
  if (!score) return null;
  // "materials lead" / "consumer discretionary leads"
  const leads = (s) => { const n = s.label.toLowerCase(); return `${n} ${n.endsWith("s") ? "lead" : "leads"}`; };
  return {
    id: "sectors", score, kicker: "Sectors",
    title: read.theme === "No clear theme" ? `${read.leader.label} led, ${read.laggard.label.toLowerCase()} lagged` : read.theme,
    body: `${read.themeBody}${read.namesLeaders ? "" : ` Best: ${read.leader.label.toLowerCase()} (${fmtPct(read.leader.move)}).`} Worst: ${read.laggard.label.toLowerCase()} (${fmtPct(read.laggard.move)}).`,
    // Name the sector that actually led. "Growth sectors lead" was wrong on
    // days when cyclicals like energy or materials carried the risk-on side.
    clause: read.theme === "Investors played defense" ? "investors play defense"
      : read.tilted && read.themeLeaders.length ? leads(read.themeLeaders[0])
      : read.theme === "No clear theme" && read.leader.move > 0 ? leads(read.leader)
      : null,
    connector: "as",
  };
}

function smallCapSignal(rut, spx) {
  if (!rut || !spx) return null;
  const dayGap = rut.move - spx.move;
  const monthGap = rut.chg1m != null && spx.chg1m != null ? rut.chg1m - spx.chg1m : 0;
  const why = "Small companies lean more on borrowing and the US economy, so they're more sensitive to interest rates and growth worries.";
  if (abs(dayGap) >= 1) {
    const better = dayGap > 0;
    return {
      id: "smallcaps", score: 22 + abs(dayGap) * 8, kicker: "Stocks",
      title: `Small caps ${better ? "outpaced" : "lagged"} big companies`,
      body: `The Russell 2000 ${moveWords(rut.move, rut.sessionOpen)} while the S&P 500 ${moveWords(spx.move, spx.sessionOpen)}. ${why}`,
      clause: `small caps ${better ? "outperform" : "lag"}`, connector: "as",
    };
  }
  if (abs(monthGap) >= 5) {
    return {
      id: "smallcaps", score: 26, kicker: "Stocks",
      title: `Small caps ${monthGap > 0 ? "ahead of" : "behind"} the S&P by ${abs(monthGap).toFixed(1)} points this month`,
      body: `Russell 2000 ${fmtPct(rut.chg1m, 1)} vs. S&P 500 ${fmtPct(spx.chg1m, 1)} over the past month. ${why}`,
    };
  }
  return null;
}

// "peaked at $5,318 on Jan 29". When the 52-week high is just the oldest day in
// the window, "peaked" would be wrong (it was higher before the window starts).
const highPhrase = (s) => s.high52AtStart
  ? `traded at ${fmtUsd(s.high52)} about a year ago, its highest close in the past 12 months,`
  : `peaked at ${fmtUsd(s.high52)} on ${shortDate(s.high52Date, s.date)}`;

function goldSignal(g) {
  if (!g) return null;
  if (g.isNewHigh) return { id: "gold", score: 42, kicker: "Commodities", title: `Gold at a 52-week high (${fmtLevel(g)})`, body: `Gold is ${upDown(g.chg1y)} over the past year. It tends to draw money when investors worry about inflation, the dollar or instability.`, clause: "gold hits a one-year high", connector: "while" };
  if (g.fromHigh != null && g.fromHigh <= -15 && !(g.z != null && abs(g.z) >= 2)) return { id: "gold", score: 21, kicker: "Commodities", title: `Gold ${abs(g.fromHigh).toFixed(0)}% below its 52-week high`, body: `It ${highPhrase(g)} and now trades at ${fmtLevel(g)}. For a metal many people treat as a safe haven, that's a steep drop.` };
  if (g.z != null && abs(g.z) >= 2) return { id: "gold", score: 20 + abs(g.z) * 10, kicker: "Commodities", title: `Gold ${g.move > 0 ? "jumps" : "drops"} ${fmtPctAbs(g.move, 1)}`, body: `That's ${abs(g.z).toFixed(1)}× a typical day for gold, which now trades at ${fmtLevel(g)}.`, clause: `gold ${g.move > 0 ? "jumps" : "slides"}`, connector: "while" };
  return null;
}

function oilSignal(o) {
  if (!o) return null;
  // Rule of thumb: $1/barrel of crude ≈ 2.4¢/gallon of gasoline (42 gallons per barrel).
  const gasNote = (usd) => `A ${fmtUsd(abs(usd), 2)} ${usd < 0 ? "drop" : "rise"} per barrel works out to roughly ${Math.round(abs(usd) * 2.4)}¢ a gallon ${usd < 0 ? "less" : "more"} at the pump, usually with a lag of a week or two.`;
  const gasSince = (usd) => `That's roughly ${Math.round(abs(usd) * 2.4)}¢ a gallon ${usd > 0 ? "more" : "less"} at the pump, all else equal.`;
  if (o.chg1m != null && abs(o.chg1m) >= 15) {
    const usd = o.last - o.last / (1 + o.chg1m / 100);
    const up = o.chg1m > 0;
    // Same rule as yields: "keeps climbing" only if oil is also up today, and a
    // move the other way needs to be at least a typical day's size.
    const clause = !isFlat(o.move) && o.move > 0 === up ? `oil ${up ? "keeps climbing" : "keeps sliding"}`
      : o.z != null && abs(o.z) >= 1 ? `oil ${up ? "falls" : "rebounds"} after a month-long ${up ? "rally" : "slide"}`
      : undefined;
    return { id: "oil", score: 40, kicker: "Commodities", title: `Oil ${up ? "up" : "down"} ${abs(o.chg1m).toFixed(0)}% in a month`, body: `WTI crude is at ${fmtLevel(o)}. ${gasNote(usd)}`, clause, connector: "while" };
  }
  if (o.z == null || abs(o.z) < 2) {
    if (o.chgYtd != null && abs(o.chgYtd) >= 30) {
      const start = o.last / (1 + o.chgYtd / 100);
      return { id: "oil", score: 24, kicker: "Commodities", title: `Oil ${o.chgYtd > 0 ? "up" : "down"} ${abs(o.chgYtd).toFixed(0)}% this year`, body: `WTI crude has gone from about ${fmtUsd(start)} to ${fmtLevel(o)} a barrel since January. ${gasSince(o.last - start)}` };
    }
    return null;
  }
  {
    return { id: "oil", score: 22 + abs(o.z) * 8, kicker: "Commodities", title: `Oil ${o.move > 0 ? "jumps" : "tumbles"} ${fmtPctAbs(o.move, 1)}`, body: `WTI crude is at ${fmtLevel(o)}. ${gasNote(o.last - o.prev)}`, clause: `oil ${o.move > 0 ? "jumps" : "tumbles"}`, connector: "while" };
  }
  return null;
}

function dollarSignal(u) {
  if (!u) return null;
  const big = u.z != null && abs(u.z) >= 2;
  // A one-year high or low is news even on a quiet day: the dollar tends to
  // grind in one direction for weeks, so its daily moves rarely look big.
  const extreme = u.isNewHigh ? "high" : u.isNewLow ? "low" : null;
  if (extreme) {
    const hi = extreme === "high";
    const month = u.chg1m != null ? `, ${hi ? "up" : "down"} ${fmtPctAbs(u.chg1m, 1)} from a month ago` : "";
    return {
      id: "usd", score: big ? Math.max(34, 20 + abs(u.z) * 6) : 34, kicker: "Currency",
      title: big ? `Dollar ${hi ? "strengthens" : "weakens"} sharply to a 52-week ${extreme}` : `Dollar at a 52-week ${extreme}`,
      body: `The dollar index ${big ? `moved ${fmtPct(u.move)} to` : "is at"} ${fmtLevel(u)}, its ${hi ? "highest" : "lowest"} level in a year${month}. ${hi
        ? "A stronger dollar makes imports and travel abroad cheaper for Americans but weighs on US companies that sell overseas."
        : "A weaker dollar makes imports and travel abroad pricier for Americans but helps US companies that sell overseas."}`,
      clause: `the dollar hits a one-year ${extreme}`, connector: "while",
    };
  }
  if (!big) return null;
  return {
    id: "usd", score: 20 + abs(u.z) * 6, kicker: "Currency",
    title: `Dollar ${u.move > 0 ? "strengthens" : "weakens"} sharply`,
    body: `The dollar index moved ${fmtPct(u.move)}. A stronger dollar makes imports and travel abroad cheaper for Americans but weighs on US companies that sell overseas. A weaker one does the reverse.`,
  };
}

function cryptoSignal(b) {
  if (!b) return null;
  if (b.isNewHigh) return { id: "btc", score: 42, kicker: "Crypto", title: `Bitcoin at a 52-week high (${fmtLevel(b)})`, body: `It's ${upDown(b.chg1y, 0)} over the past year. Crypto swings far harder than stocks, in both directions.`, clause: "bitcoin hits a one-year high", connector: "while" };
  // A new low is always a down day, so a big move here is always a drop.
  if (b.isNewLow) {
    const below = `${abs(b.fromHigh).toFixed(0)}% below its 52-week high`;
    return b.z != null && abs(b.z) >= 2
      ? { id: "btc", score: Math.max(42, 20 + abs(b.z) * 8), kicker: "Crypto", title: `Bitcoin drops ${fmtPctAbs(b.move, 1)} to a 52-week low`, body: `Even by crypto standards that's big: about ${abs(b.z).toFixed(1)}× a typical day (±${fmtNum(b.sd, 1)}%). At ${fmtLevel(b)}, Bitcoin is at its lowest price in a year and ${below}.`, clause: "bitcoin drops to a one-year low", connector: "while" }
      : { id: "btc", score: 42, kicker: "Crypto", title: `Bitcoin at a 52-week low (${fmtLevel(b)})`, body: `It's ${below} and ${upDown(b.chg1y, 0)} over the past year. Crypto swings far harder than stocks, in both directions.`, clause: "bitcoin hits a one-year low", connector: "while" };
  }
  if (b.z != null && abs(b.z) >= 2) return { id: "btc", score: 20 + abs(b.z) * 8, kicker: "Crypto", title: `Bitcoin ${b.move > 0 ? "jumps" : "drops"} ${fmtPctAbs(b.move, 1)}`, body: `Even by crypto standards that's big: about ${abs(b.z).toFixed(1)}× a typical day (±${fmtNum(b.sd, 1)}%). Bitcoin is now ${fmtLevel(b)}.`, clause: `bitcoin ${b.move > 0 ? "jumps" : "drops"}`, connector: "while" };
  if (b.fromHigh != null && b.fromHigh <= -25) return { id: "btc", score: 24, kicker: "Crypto", title: `Bitcoin ${abs(b.fromHigh).toFixed(0)}% below its 52-week high`, body: `It ${highPhrase(b)} and now trades at ${fmtLevel(b)}. Drawdowns this deep are routine for crypto.` };
  return null;
}

function curveSignal(t10, t3m) {
  if (!t10 || !t3m) return null;
  const spread = t10.last - t3m.last;
  const explain = "Long-term rates are normally higher than short-term ones. When the 10-year dips below the 3-month bill (an \"inverted\" curve), it has preceded most US recessions, though with long and uneven lags.";
  if (spread < 0) return { id: "curve", score: 40, kicker: "Rates", title: `Yield curve inverted (${fmtNum(spread, 2)} pts)`, body: explain };
  if (spread < 0.25) return { id: "curve", score: 20, kicker: "Rates", title: "Yield curve nearly flat", body: `The 10-year pays just ${fmtNum(spread, 2)} points more than the 3-month bill. ${explain}` };
  return { id: "curve", score: 8, kicker: "Rates", title: `Yield curve is positive (+${fmtNum(spread, 2)} pts)`, body: `The 10-year pays more than the 3-month bill, which is the normal shape. ${explain}` };
}

function bigPictureSignal(spx) {
  if (!spx || spx.chgYtd == null) return null;
  const hi = shortDate(spx.high52Date, spx.date);
  const trend = spx.ma200 ? ` It's ${spx.last >= spx.ma200 ? "above" : "below"} its 200-day average, a common gauge of the longer-term trend.` : "";
  return {
    id: "big-picture", score: 10, kicker: "Big picture",
    title: `S&P 500 ${spx.chgYtd >= 0 ? "up" : "down"} ${abs(spx.chgYtd).toFixed(1)}% this year`,
    body: `${spx.isNewHigh ? "It's at its 52-week high." : `It's ${abs(spx.fromHigh).toFixed(1)}% below its ${hi} high.`}${trend}`,
  };
}

// ---------- the day's read ----------

export function moodFromVix(vix) {
  if (!vix) return null;
  const v = vix.last;
  const label = v < 13 ? "Very calm" : v < 17 ? "Calm" : v < 22 ? "Normal" : v < 30 ? "Nervous" : "Fearful";
  return { label, vix: v };
}

function regimeSentence(spx, t10, gold) {
  if (!spx || !t10 || spx.z == null) return null;
  if (abs(spx.z) < 0.5 || abs(t10.move) < 3) return null;
  const stocksUp = spx.move > 0, yieldsUp = t10.move > 0;
  if (!stocksUp && yieldsUp) return "Stocks falling while yields rise often means investors are worried about interest rates staying high.";
  if (!stocksUp && !yieldsUp) return gold && gold.move > 0.5
    ? "Stocks down, yields down and gold up is a classic flight to safety: money leaving risky assets for bonds and gold."
    : "Stocks and yields falling together usually means investors are moving toward safer bonds.";
  if (stocksUp && yieldsUp) return "Stocks and yields rising together usually reflects optimism about economic growth.";
  return "Rising stocks and falling yields often go together, since lower borrowing costs make stocks more attractive.";
}

export function buildInsights({ series, sectors, fetchedAt }, rates) {
  const { spx, dji, ixic, rut, vix, t3m, t10y, gold, oil, usd, btc } = series;
  const open = spx?.sessionOpen ?? false;
  const mortgageRate = rates?.mortgage30?.value ?? null;
  const read = sectorRead(sectors, spx);

  const signals = [
    spxMoveSignal(spx),
    highLowSignal(spx, "S&P 500", "spx-level"),
    !spx || abs(spx.streak) < 3 ? streakSignal(ixic, "Nasdaq", "ixic-streak") : streakSignal(spx, "S&P 500", "spx-streak"),
    highLowSignal(ixic, "Nasdaq", "ixic-level"),
    yieldSignal(t10y, mortgageRate),
    vixSignal(vix),
    sectorSignal(read),
    smallCapSignal(rut, spx),
    goldSignal(gold),
    oilSignal(oil),
    dollarSignal(usd),
    cryptoSignal(btc),
    curveSignal(t10y, t3m),
    bigPictureSignal(spx),
  ].filter(Boolean).sort((a, b) => b.score - a.score);

  // The Nasdaq only earns its own card when it tells a different story than the S&P.
  const spxLevel = signals.find((s) => s.id === "spx-level");
  const deduped = signals.filter((s) => !(s.id === "ixic-level" && spxLevel && spxLevel.type === s.type));

  const perKicker = {};
  const varied = deduped.filter((s) => (perKicker[s.kicker] = (perKicker[s.kicker] ?? 0) + 1) <= 2);
  const notable = varied.filter((s) => s.score >= 20).slice(0, 4);
  const standouts = notable.length >= 3 ? notable : [...notable, ...varied.filter((s) => s.score < 20)].slice(0, 3);

  // Headline: the stock market's day, plus the most notable thing elsewhere.
  let headline = "Today's market snapshot";
  if (spx) {
    const moveSig = deduped.find((s) => s.id === "spx-move");
    const lead = spx.isNewHigh ? "S&P 500 hits a 52-week high" : stocksPhrase(spx);
    // A record-size day is the story. Lead with it instead of letting another
    // card's clause ("with the Nasdaq in correction territory") bury it.
    const recordDay = moveSig && !spx.isNewHigh && (!spx.lastComparable || abs(spx.z) >= 3);
    const second = recordDay ? null : deduped.find((s) => s.clause && s.score >= 25 && (!s.id.startsWith("spx") || (s.id === "spx-level" && !spx.isNewHigh)));
    if (second) headline = `${lead} ${second.connector} ${second.clause}`;
    else if (moveSig) headline = `${lead}${moveSig.headlineTail}`;
    else headline = lead;
  }

  // The story: 3–6 sentences, each only if its data is present.
  const story = [];
  if (spx) {
    const flat = isFlat(spx.move);
    story.push(`The S&P 500 ${moveWords(spx.move, open, true)} ${open || flat ? "at" : "to"} ${fmtNum(spx.last, 2)}, ${typicality(spx)}.`);
    const others = [ixic && `the Nasdaq ${moveWords(ixic.move, open)}`, dji && `the Dow ${moveWords(dji.move, open)}`].filter(Boolean);
    if (others.length) story[story.length - 1] += ` Elsewhere, ${others.join(" and ")}.`;
  }
  if (read) {
    const lead = `${read.leader.label} (${fmtPct(read.leader.move)})`, lag = `${read.laggard.label.toLowerCase()} (${fmtPct(read.laggard.move)})`;
    if (read.up === 0) story.push(`All ${read.total} sectors ${open ? "are down" : "fell"}. ${lead} held up best and ${lag} ${open ? "is down" : "fell"} the most.`);
    else if (read.up === read.total) story.push(`All ${read.total} sectors ${open ? "are up" : "rose"}. ${lead} led and ${lag} gained the least.`);
    else {
      const be = open ? (read.up === 1 ? "is" : "are") : (read.up === 1 ? "was" : "were");
      story.push(`${read.up} of ${read.total} sectors ${be} higher. ${lead} led and ${lag} lagged.`);
    }
  }
  if (t10y) {
    const bp = Math.round(t10y.move);
    let s = bp === 0
      ? `The 10-year Treasury yield ${open ? "is" : "was"} unchanged at **${fmtNum(t10y.last, 2)}%**`
      : `The 10-year Treasury yield ${verb(bp, open)} ${abs(bp)} basis ${abs(bp) === 1 ? "point" : "points"} to **${fmtNum(t10y.last, 2)}%**`;
    // Mid-session the day hasn't closed yet, so it's a "level", not a "close".
    if (t10y.isNewHigh) s += `, its highest ${open ? "level" : "close"} in a year`;
    else if (t10y.isNewLow) s += `, its lowest ${open ? "level" : "close"} in a year`;
    else if (t10y.chg1m != null && abs(t10y.chg1m) >= 20) s += `, ${t10y.chg1m > 0 ? "up" : "down"} ${abs(Math.round(t10y.chg1m))} bp over the past month`;
    story.push(`${s}.`);
  }
  const regime = regimeSentence(spx, t10y, gold);
  if (regime) story.push(regime);
  if (spx && spx.chgYtd != null) {
    story.push(spx.isNewHigh
      ? `Zooming out, the S&P 500 is ${upDown(spx.chgYtd)} this year and sitting at its 52-week high.`
      : `Zooming out, the S&P 500 is ${upDown(spx.chgYtd)} this year and ${abs(spx.fromHigh).toFixed(1)}% below its ${shortDate(spx.high52Date, spx.date)} high.`);
  }

  return { headline, story, standouts, sectors: read, mood: moodFromVix(vix), money: moneyImpact(series, rates, fetchedAt) };
}

// ---------- what it means for your money ----------

const shiftDays = (key, n) => {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const etClock = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
function etNow(iso) {
  if (!iso) return null;
  const p = Object.fromEntries(etClock.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}

// Freddie Mac's PMMS averages purchase applications from Thursday 12 AM through
// Wednesday 11:59 PM ET, and publishes the next day (Thursday) at noon ET. FRED
// dates each reading by its release day, so the week it reflects is the 7 days
// before that date. (Thanksgiving week it publishes Wednesday; close enough.)
export function mortgageOutlook(t10y, m, fetchedAt) {
  if (!t10y || !m?.date) return null;
  const then = t10y.avgBetween(shiftDays(m.date, -7), shiftDays(m.date, -1));
  if (then == null) return null;
  const moved = (t10y.last - then) * 100;
  const now = etNow(fetchedAt);
  const next = now && now.date === shiftDays(m.date, 7) && now.hour < 12 ? "today's noon reading" : "the next weekly reading";
  if (abs(moved) >= 5) {
    return `The 10-year yield is ${moved > 0 ? "up" : "down"} ${abs(Math.round(moved))} bp from its average during the week that survey covered, which usually shows up as ${moved > 0 ? "higher" : "lower"} mortgage rates in ${next}.`;
  }
  return `The 10-year yield is close to its average during the week that survey covered, so ${next} is likely to be similar.`;
}

function moneyImpact({ spx, t10y, t3m }, rates, fetchedAt) {
  const out = {};
  if (spx) {
    const at = (pct) => (pct == null ? null : EXAMPLE_BALANCE * pct / 100);
    out.invest = {
      balance: EXAMPLE_BALANCE,
      rows: [
        { label: spx.sessionOpen ? "Today so far" : "Latest session", v: at(spx.move) },
        { label: "Past month", v: at(spx.chg1m) },
        { label: "This year", v: at(spx.chgYtd) },
        { label: "Past 12 months", v: at(spx.chg1y) },
      ],
      typicalDay: at(spx.sd),
    };
  }

  const m = rates?.mortgage30;
  if (m?.value) {
    const pay = monthlyPayment(EXAMPLE_LOAN, m.value);
    const payYearAgo = m.yearAgo ? monthlyPayment(EXAMPLE_LOAN, m.yearAgo.value) : null;
    // Freddie Mac's weekly survey lags the bond market; compare the 10-year now
    // with where it was while that survey's applications came in.
    const outlook = mortgageOutlook(t10y, m, fetchedAt);
    out.mortgage = {
      rate: m.value, date: m.date, loan: EXAMPLE_LOAN, payment: pay,
      yearAgoRate: m.yearAgo?.value ?? null,
      yearAgoDiff: payYearAgo != null ? pay - payYearAgo : null,
      outlook,
    };
  }

  const avg = rates?.savingsNatAvg?.value;
  const cpi = rates?.cpiYoY?.value;
  const cash = t3m?.last ?? rates?.t1mo?.value ?? null;
  if (avg != null && cash != null) {
    out.savings = {
      balance: EXAMPLE_BALANCE,
      avgRate: avg, cashRate: cash, cpi,
      avgEarns: EXAMPLE_BALANCE * avg / 100,
      cashEarns: EXAMPLE_BALANCE * cash / 100,
      realLossAvg: cpi != null ? EXAMPLE_BALANCE * (cpi - avg) / 100 : null,
    };
  }
  return out;
}
