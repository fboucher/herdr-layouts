// Repo Radar: a card board of a GitHub owner's repositories that shows which
// ones need attention (staleness, unreleased work on dev / v-next, PRs, issues).
//
// Parts (props.part): "bar" (title, totals, refresh; also owns the fetching),
// "filters" (search, sort, filters), "grid" (cards), "detail" (selected repo),
// "log" (activity: refreshes and full error messages), "tabs" (the selected space's tabs,
// above the terminal area that shows its active tab).
// The parts talk through shared state, keys prefixed "rr.".
//
// Tune the attention rules here:
const RELEASE_BRANCHES = ["v-next", "next", "dev", "develop"]; // first one found is compared with the default branch
const RELEASE_DUE_AHEAD = 10; // commits waiting on the release branch before "release due"
const STALE_DAYS = 90; // days without an update before a repo with open work is "quiet"
const LEVELS = { high: 45, med: 20, low: 5 }; // attention score thresholds
const REFRESH_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 45 * 1000; // one GitHub call; fetch has no timeout of its own
const LOADING_STALE_MS = 5 * 60 * 1000; // a "loading" flag older than this was left by a fetch that never finished
const LOG_MAX = 40;

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, props, shared, setShared, theme, window as win, layoutOptions, spaces, panes, run, layout, openOverlay } from "herdr";

// ---------- pure helpers ----------

const DAY = 864e5;
const days = (iso) => (iso ? Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / DAY)) : null);
function ago(iso) {
  const d = days(iso);
  if (d === null) return "never";
  if (d < 1) return "today";
  if (d < 14) return `${d}d`;
  if (d < 60) return `${Math.floor(d / 7)}w`;
  if (d < 730) return `${Math.floor(d / 30)}mo`;
  return `${Math.floor(d / 365)}y`;
}
const pad = (n) => String(n).padStart(2, "0");
const clock = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };

// rr.loading holds the time a refresh started. Shared state is saved across restarts, so a
// refresh cut off by a quit (or an old `true`) must not count as one still running.
const loadingSince = () => { const v = shared("rr.loading"); return typeof v === "number" ? v : null; };
const isLoading = () => { const v = loadingSince(); return v !== null && Date.now() - v < LOADING_STALE_MS; };

/** Adds a line to the Activity panel (newest first). level: info | ok | warn | error. */
function log(level, text) {
  const prev = shared("rr.log") ?? [];
  setShared("rr.log", [{ at: Date.now(), level, text: String(text) }, ...prev].slice(0, LOG_MAX));
}

/** Rejects if `promise` takes longer than `ms`. `cx` is the running task's own context. */
function withTimeout(cx, promise, ms, what) {
  return Promise.race([
    promise,
    new Promise((_, reject) => cx.timer.after(ms, () => reject(new Error(`${what} timed out after ${Math.round(ms / 1000)}s`)))),
  ]);
}

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const c of node?.children ?? []) { const f = findNode(c, id); if (f) return f; }
  return null;
}
const TERMINAL = "terminal"; // layout id of the terminal area (tab strip + active tab)

const newest = (...isos) => isos.filter(Boolean).sort().pop() ?? null;

/** Turn a raw GraphQL node (+ optional compare result) into what the cards show. */
function shape(node, cmp) {
  const def = node.defaultBranchRef?.name ?? "main";
  const names = (node.refs?.nodes ?? []).map((n) => n.name);
  const rb = RELEASE_BRANCHES.find((b) => b !== def && names.includes(b)) ?? null;
  const defDate = node.defaultBranchRef?.target?.committedDate ?? null;
  const rbDate = cmp?.rbDate ?? null;
  return {
    name: node.name,
    url: node.url,
    description: node.description ?? "",
    isFork: node.isFork,
    isArchived: node.isArchived,
    isPrivate: node.isPrivate,
    lang: node.primaryLanguage?.name ?? "",
    pushedAt: node.pushedAt,
    updated: newest(defDate, rbDate),
    defaultBranch: def,
    releaseBranch: rb,
    ahead: cmp?.ahead ?? 0, // commits on the release branch that the default branch lacks
    behind: cmp?.behind ?? 0, // commits on the default branch that the release branch lacks
    waitingSince: cmp?.oldest ?? null,
    issues: node.issues?.totalCount ?? 0,
    prs: node.pullRequests?.totalCount ?? 0,
    stars: node.stargazerCount ?? 0,
    forks: node.forkCount ?? 0,
    release: node.latestRelease ? { tag: node.latestRelease.tagName, at: node.latestRelease.publishedAt } : null,
    branchCount: names.length,
  };
}

/** Attention: a score, a level, and the reasons (chips) behind it. */
function assess(r) {
  const reasons = [];
  let score = 0;
  if (r.isArchived) return { score: 0, level: "ok", reasons: [{ text: "archived", tone: "dim" }] };
  if (r.releaseBranch && r.ahead > 0) {
    score += Math.min(r.ahead, 50) * 1.2;
    const waiting = r.waitingSince ? ` · ${ago(r.waitingSince)}` : "";
    reasons.push({ text: `${r.releaseBranch} +${r.ahead}${waiting}`, tone: r.ahead >= RELEASE_DUE_AHEAD ? "high" : r.ahead >= 3 ? "med" : "low" });
  }
  if (r.prs > 0) {
    score += Math.min(r.prs, 10) * 4;
    reasons.push({ text: `${r.prs} PR${r.prs > 1 ? "s" : ""}`, tone: r.prs >= 3 ? "med" : "low" });
  }
  if (r.issues > 0) {
    score += Math.min(r.issues, 20) * 1.5;
    reasons.push({ text: `${r.issues} issue${r.issues > 1 ? "s" : ""}`, tone: r.issues >= 10 ? "med" : "low" });
  }
  const stale = days(r.updated) ?? 0;
  const hasWork = r.prs + r.issues + r.ahead > 0;
  if (hasWork && stale >= STALE_DAYS) {
    score += Math.min(stale, 180) / 18; // a nudge only: active work and release gaps should outrank dead repos
    reasons.push({ text: `quiet ${ago(r.updated)}`, tone: "med" });
  } else if (stale >= 365) {
    reasons.push({ text: `dormant ${ago(r.updated)}`, tone: "dim" });
  }
  if (r.releaseBranch && r.behind > 0 && r.ahead === 0) reasons.push({ text: `${r.releaseBranch} behind ${r.behind}`, tone: "low" });
  const level = score >= LEVELS.high ? "high" : score >= LEVELS.med ? "med" : score >= LEVELS.low ? "low" : "ok";
  return { score, level, reasons };
}

const SORTS = [
  ["attention", "Attention", (a, b) => b.a.score - a.a.score],
  ["updated", "Recent", (a, b) => (b.updated ?? "").localeCompare(a.updated ?? "")],
  ["stale", "Stalest", (a, b) => (a.updated ?? "").localeCompare(b.updated ?? "")],
  ["release", "Release gap", (a, b) => b.ahead - a.ahead],
  ["issues", "Issues", (a, b) => b.issues - a.issues],
  ["prs", "PRs", (a, b) => b.prs - a.prs],
  ["stars", "Stars", (a, b) => b.stars - a.stars],
  ["forks", "Forks", (a, b) => b.forks - a.forks],
  ["name", "Name", (a, b) => a.name.localeCompare(b.name)],
];

const DEFAULT_FILTERS = { forks: "hide", archived: "hide", vis: "all", attention: false, release: false, prs: false, issues: false, stale: false };
const filtersNow = () => ({ ...DEFAULT_FILTERS, ...(shared("rr.filters") ?? {}) });

function visibleRepos() {
  const data = shared("rr.data");
  if (!data) return [];
  const f = filtersNow();
  const q = (shared("rr.query") ?? "").toLowerCase().trim();
  const sort = SORTS.find((s) => s[0] === (shared("rr.sort") ?? "attention")) ?? SORTS[0];
  const dir = shared("rr.dir") === "asc" ? -1 : 1;
  const tri = (mode, v) => (mode === "hide" ? !v : mode === "only" ? v : true);
  const rows = data.repos
    .map((r) => ({ ...r, a: assess(r) }))
    .filter((r) => tri(f.forks, r.isFork) && tri(f.archived, r.isArchived))
    .filter((r) => (f.vis === "public" ? !r.isPrivate : f.vis === "private" ? r.isPrivate : true))
    .filter((r) => !f.attention || r.a.level === "high" || r.a.level === "med")
    .filter((r) => !f.release || (r.releaseBranch && r.ahead > 0))
    .filter((r) => !f.prs || r.prs > 0)
    .filter((r) => !f.issues || r.issues > 0)
    .filter((r) => !f.stale || (days(r.updated) ?? 0) >= STALE_DAYS)
    .filter((r) => !q || r.name.toLowerCase().includes(q) || r.description.toLowerCase().includes(q) || r.lang.toLowerCase().includes(q));
  rows.sort((a, b) => dir * sort[2](a, b) || a.name.localeCompare(b.name));
  return rows;
}

function tone(t, name) {
  return { high: t.blocked, med: t.working, low: t.accent, ok: t.done, dim: t.dim }[name] ?? t.muted;
}
const alpha = (hex, a) => (typeof hex === "string" && hex.startsWith("#") && hex.length >= 7 ? hex.slice(0, 7) + a : hex);

function openUrl(url) {
  const p = win()?.platform;
  if (p === "windows") exec("cmd", ["/c", "start", "", url]);
  else if (p === "macos") exec("open", [url]);
  else exec("xdg-open", [url]);
}

// ---------- GitHub access ----------

class GitHub {
  constructor() { this.token = null; }

  async auth(owner) {
    if (this.token) return this.token;
    let r;
    try {
      r = await exec("gh", ["auth", "token", "--user", owner], { timeout: 15000 }); // the owner's own login when gh has it
      if (r.code !== 0 || !r.stdout.trim()) r = await exec("gh", ["auth", "token"], { timeout: 15000 });
    } catch (e) {
      throw new Error("Could not run gh (is the GitHub CLI installed and on PATH?): " + (e?.message ?? e));
    }
    if (r.code !== 0 || !r.stdout.trim()) throw new Error("gh auth token failed: " + (r.stderr || "is gh logged in? Run: gh auth login").trim());
    return (this.token = r.stdout.trim());
  }

  async gql(cx, owner, query, variables) {
    const token = await this.auth(owner);
    const send = () => withTimeout(cx, fetch("https://api.github.com/graphql", {
      method: "POST",
      headers: { Authorization: "bearer " + token, "Content-Type": "application/json", "User-Agent": "herdr-repo-radar" },
      body: JSON.stringify({ query, variables }),
    }), REQUEST_TIMEOUT_MS, "GitHub request");
    let res;
    try {
      res = await send();
    } catch (e) {
      // A dropped connection ("error sending request") or a timeout: try once more before giving up.
      log("warn", `GitHub request failed, retrying once: ${e?.message ?? e}`);
      res = await send();
    }
    if (res.status === 401) this.token = null; // a revoked token: ask gh again next time
    let body;
    try { body = await res.json(); } catch (e) { throw new Error(`GitHub HTTP ${res.status}: the answer was not JSON`); }
    if (!body?.data) throw new Error(`GitHub HTTP ${res.status}: ` + (body?.message ?? body?.errors?.map((x) => x.message).join("; ") ?? "no data"));
    return body; // may carry partial errors (e.g. a branch that doesn't exist); callers cope
  }
}

const LIST_QUERY = `query($login:String!,$after:String){repositoryOwner(login:$login){repositories(first:40,after:$after,ownerAffiliations:OWNER,orderBy:{field:PUSHED_AT,direction:DESC}){pageInfo{hasNextPage endCursor} nodes{
  name url description isArchived isFork isPrivate pushedAt stargazerCount forkCount
  primaryLanguage{name} issues(states:OPEN){totalCount} pullRequests(states:OPEN){totalCount}
  defaultBranchRef{name target{... on Commit{committedDate}}}
  refs(refPrefix:"refs/heads/",first:50){nodes{name}}
  latestRelease{tagName publishedAt}}}}}`;

async function fetchAll(cx, gh, owner) {
  const nodes = [];
  let after = null;
  for (let page = 0; page < 5; page++) {
    const { data, errors } = await gh.gql(cx, owner, LIST_QUERY, { login: owner, after });
    if (errors?.length) log("warn", `Page ${page + 1}: GitHub reported ${errors.length} problem${errors.length > 1 ? "s" : ""}: ${errors[0].message}`);
    const repos = data?.repositoryOwner?.repositories;
    if (!repos) throw new Error(`No GitHub user or org called "${owner}"`);
    nodes.push(...repos.nodes);
    if (!repos.pageInfo.hasNextPage) break;
    after = repos.pageInfo.endCursor;
  }
  // Which repos have a release branch? One batched compare per 20 of them.
  const jobs = [];
  for (const n of nodes) {
    if (n.isArchived) continue;
    const def = n.defaultBranchRef?.name;
    const names = (n.refs?.nodes ?? []).map((x) => x.name);
    const rb = RELEASE_BRANCHES.find((b) => b !== def && names.includes(b));
    if (def && rb) jobs.push({ n, def, rb });
  }
  const cmp = new Map();
  for (let i = 0; i < jobs.length; i += 20) {
    const chunk = jobs.slice(i, i + 20);
    const q = "query{" + chunk.map((j, k) =>
      `c${k}:repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(j.n.name)}){` +
      `ref(qualifiedName:${JSON.stringify("refs/heads/" + j.def)}){compare(headRef:${JSON.stringify(j.rb)}){aheadBy behindBy commits(first:1){nodes{committedDate}}}}` +
      `r${k}:ref(qualifiedName:${JSON.stringify("refs/heads/" + j.rb)}){target{... on Commit{committedDate}}}}`
    ).join(" ") + "}";
    try {
      const { data } = await gh.gql(cx, owner, q, {});
      chunk.forEach((j, k) => {
        const c = data?.[`c${k}`]?.ref?.compare;
        if (c) cmp.set(j.n.name, { ahead: c.aheadBy, behind: c.behindBy, oldest: c.commits?.nodes?.[0]?.committedDate ?? null, rbDate: data[`c${k}`]?.[`r${k}`]?.target?.committedDate ?? null });
      });
    } catch (e) {
      // A failed batch just leaves those repos without a gap figure.
      log("warn", `Release-gap check failed for ${chunk.map((j) => j.n.name).join(", ")}: ${e?.message ?? e}`);
    }
  }
  return nodes.map((n) => shape(n, cmp.get(n.name)));
}

const DETAIL_QUERY = `query($o:String!,$n:String!){repository(owner:$o,name:$n){
  pullRequests(states:OPEN,first:8,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number title url isDraft updatedAt author{login}}}
  issues(states:OPEN,first:8,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number title url updatedAt author{login}}}
  defaultBranchRef{target{... on Commit{history(first:5){nodes{messageHeadline committedDate author{name}}}}}}
  refs(refPrefix:"refs/heads/",first:8,orderBy:{field:TAG_COMMIT_DATE,direction:DESC}){nodes{name target{... on Commit{committedDate}}}}}}`;

// ---------- small UI pieces ----------

function chip(t, id, label, active, onClick, color) {
  const c = color ?? t.accent;
  return div().id(id).h(24).px(9).flex().items_center().rounded(12).text_size(11.5).cursor_pointer().flex_none()
    .border_1().border_color(active ? c : t.border)
    .bg(active ? alpha(c, "26") : "#00000000")
    .text_color(active ? t.foreground : t.muted)
    .hover((s) => s.bg(active ? alpha(c, "33") : t.hover))
    .on_click((_e, cx) => { onClick(cx); })
    .child(label);
}

function stat(t, value, label, hot) {
  return v_flex().flex_1().items_center().gap(1)
    .child(div().text_size(15).font_semibold().text_color(hot ? hot : t.foreground).child(String(value)))
    .child(div().text_size(10).text_color(t.dim).child(label));
}

function pill(t, text, toneName) {
  const c = tone(t, toneName);
  return div().px(7).h(18).flex().items_center().rounded(9).text_size(10.5).flex_none().whitespace_nowrap()
    .bg(alpha(c, "26")).text_color(c).child(text);
}

// ---------- the view ----------

export default class RepoRadar extends View {
  init(p, cx) {
    this.part = (props()?.part) ?? "grid";
    this.gh = new GitHub();
    if (this.part === "filters") {
      this.input = InputState.new({ placeholder: "Search repos, descriptions, languages…" });
      this.input.on("change", (_e, cx2) => { setShared("rr.query", this.input.value()); });
    }
    if (this.part === "bar") {
      const data = shared("rr.data");
      const owner = this.owner();
      // A saved error is from an earlier run: try again rather than show it until the next tick.
      if (!data || data.owner !== owner || shared("rr.error") || Date.now() - data.fetchedAt > REFRESH_MS) this.refresh(cx);
      cx.timer.every(REFRESH_MS, (cx2) => this.refresh(cx2));
    }
  }

  owner() { return props()?.owner || "fboucher"; }

  refresh(cx) {
    if (isLoading()) return;
    const started = Date.now();
    setShared("rr.loading", started);
    setShared("rr.error", null);
    const owner = this.owner();
    log("info", `Refreshing repositories for @${owner}…`);
    cx.spawn(async (cx2) => {
      try {
        const repos = await fetchAll(cx2, this.gh, owner);
        setShared("rr.data", { owner, fetchedAt: Date.now(), repos });
        log("ok", `Loaded ${repos.length} repositories in ${((Date.now() - started) / 1000).toFixed(1)}s`);
      } catch (e) {
        const msg = String(e?.message ?? e);
        setShared("rr.error", msg);
        log("error", `Refresh failed: ${msg}`);
      } finally {
        if (loadingSince() === started) setShared("rr.loading", null);
        cx2.notify();
      }
    });
  }

  select(name, cx) {
    if (shared("rr.selected") === name) { setShared("rr.selected", null); return; }
    setShared("rr.selected", name);
    setShared("rr.detail", { name, loading: true });
    const owner = this.owner();
    cx.spawn(async (cx2) => {
      try {
        const { data } = await this.gh.gql(cx2, owner, DETAIL_QUERY, { o: owner, n: name });
        setShared("rr.detail", { name, data: data.repository });
      } catch (e) {
        const msg = String(e?.message ?? e);
        setShared("rr.detail", { name, error: msg });
        log("error", `Details for ${name} failed: ${msg}`);
      }
    });
  }

  render(cx) {
    switch (this.part) {
      case "bar": return this.renderBar();
      case "filters": return this.renderFilters();
      case "detail": return this.renderDetail();
      case "log": return this.renderLog();
      case "tabs": return this.renderTabs();
      default: return this.renderGrid();
    }
  }

  // --- top bar ---
  renderBar() {
    const t = theme();
    const data = shared("rr.data");
    const loading = isLoading();
    const err = shared("rr.error");
    const all = (data?.repos ?? []).map((r) => ({ ...r, a: assess(r) })).filter((r) => !r.isArchived && !r.isFork);
    const attn = all.filter((r) => r.a.level === "high" || r.a.level === "med").length;
    const due = all.filter((r) => r.releaseBranch && r.ahead >= RELEASE_DUE_AHEAD).length;
    const sum = (k) => all.reduce((n, r) => n + r[k], 0);
    const shown = visibleRepos().length;
    return h_flex().id("rr-bar").size_full().px(18).gap(14).items_center().bg(t.chrome).text_size(12)
      .child(div().text_size(14).font_semibold().text_color(t.foreground).child("Repo Radar"))
      .child(div().text_color(t.muted).child(`@${this.owner()}`))
      .child(div().flex_1())
      .child(h_flex().w(520).flex_none().gap(4)
        .child(stat(t, `${shown}/${data?.repos?.length ?? 0}`, "shown"))
        .child(stat(t, attn, "need attention", attn ? t.working : null))
        .child(stat(t, due, "releases due", due ? t.blocked : null))
        .child(stat(t, sum("prs"), "open PRs"))
        .child(stat(t, sum("issues"), "open issues"))
        .child(stat(t, sum("stars"), "stars")))
      .child(div().text_color(err ? t.blocked : t.dim).max_w(260).truncate()
        .child(err ? "Refresh failed: see Activity ↘" : loading ? "Refreshing…" : data ? `Updated ${ago(new Date(data.fetchedAt).toISOString()) === "today" ? "just now" : ago(new Date(data.fetchedAt).toISOString()) + " ago"}` : ""))
      .child(this.terminalChip(t))
      .child(chip(t, "rr-refresh", loading ? "…" : "Refresh", false, (cx) => this.refresh(cx)));
  }

  // --- search / sort / filters ---
  renderFilters() {
    const t = theme();
    const sort = shared("rr.sort") ?? "attention";
    const dirAsc = shared("rr.dir") === "asc";
    const f = filtersNow();
    const setF = (patch) => setShared("rr.filters", { ...f, ...patch });
    const cycle = (key, order) => setF({ [key]: order[(order.indexOf(f[key]) + 1) % order.length] });
    const row = () => h_flex().gap(6).items_center().overflow_hidden();
    return v_flex().id("rr-filters").size_full().px(18).py(8).gap(8).bg(t.chrome).text_size(12)
      .child(row()
        .child(div().w(300).flex_none().h(26).px(9).flex().items_center().rounded(8).border_1().border_color(t.border).bg(t.background)
          .child(Input.new(this.input).h_full().w_full().text_size(12).text_color(t.foreground)))
        .child(div().ml(8).text_size(11).text_color(t.dim).flex_none().child("Sort"))
        .children(SORTS.map(([k, label]) => chip(t, "rr-sort-" + k, label, sort === k, () => setShared("rr.sort", k))))
        .child(chip(t, "rr-dir", dirAsc ? "↑ reversed" : "↓ default", dirAsc, () => setShared("rr.dir", dirAsc ? "desc" : "asc"), t.muted)))
      .child(row()
        .child(div().text_size(11).text_color(t.dim).flex_none().child("Filter"))
        .child(chip(t, "rr-f-attn", "Needs attention", f.attention, () => setF({ attention: !f.attention }), t.working))
        .child(chip(t, "rr-f-rel", "Release gap", f.release, () => setF({ release: !f.release }), t.blocked))
        .child(chip(t, "rr-f-prs", "Open PRs", f.prs, () => setF({ prs: !f.prs })))
        .child(chip(t, "rr-f-iss", "Open issues", f.issues, () => setF({ issues: !f.issues })))
        .child(chip(t, "rr-f-stale", `Quiet ${STALE_DAYS}d+`, f.stale, () => setF({ stale: !f.stale }), t.working))
        .child(div().w(1).h(16).bg(t.border).flex_none())
        .child(chip(t, "rr-f-forks", `Forks: ${f.forks}`, f.forks !== "hide", () => cycle("forks", ["hide", "show", "only"]), t.muted))
        .child(chip(t, "rr-f-arch", `Archived: ${f.archived}`, f.archived !== "hide", () => cycle("archived", ["hide", "show", "only"]), t.muted))
        .child(chip(t, "rr-f-vis", `Visibility: ${f.vis}`, f.vis !== "all", () => cycle("vis", ["all", "public", "private"]), t.muted))
        .child(chip(t, "rr-f-reset", "Reset", false, () => { setShared("rr.filters", DEFAULT_FILTERS); setShared("rr.query", ""); this.input.set_value?.(""); }, t.muted)));
  }

  // --- card grid ---
  renderGrid() {
    const t = theme();
    const data = shared("rr.data");
    const err = shared("rr.error");
    const sel = shared("rr.selected");
    const compact = layoutOptions()?.card_size === "compact";
    if (!data) {
      return div().size_full().bg(t.background).flex().items_center().justify_center().text_color(err ? t.blocked : t.muted).text_size(13)
        .child(err ? "Could not load repositories. The full message is in Activity, bottom right." : "Loading repositories…");
    }
    const rows = visibleRepos();
    if (!rows.length) {
      return div().size_full().bg(t.background).flex().items_center().justify_center().text_color(t.muted).text_size(13).child("No repository matches these filters.");
    }
    return div().id("rr-scroll").size_full().bg(t.background).overflow_y_scrollbar().child(
      div().flex().flex_wrap().gap(12).p(16).items_start().children(rows.map((r) => this.card(t, r, sel === r.name, compact))));
  }

  card(t, r, selected, compact) {
    const c = tone(t, r.a.level);
    const upd = days(r.updated);
    const updColor = upd === null ? t.dim : upd >= 180 ? t.blocked : upd >= STALE_DAYS ? t.working : t.muted;
    const gap = r.releaseBranch
      ? r.ahead > 0
        ? { text: `${r.releaseBranch} is ${r.ahead} ahead of ${r.defaultBranch}${r.waitingSince ? ` · oldest ${ago(r.waitingSince)}` : ""}`, color: r.ahead >= RELEASE_DUE_AHEAD ? t.blocked : r.ahead >= 3 ? t.working : t.muted }
        : { text: `${r.releaseBranch} in sync with ${r.defaultBranch}`, color: t.dim }
      : { text: "no dev / v-next branch", color: t.dim };
    return v_flex().id("rr-card-" + r.name).w(compact ? 258 : 300).flex_none().gap(compact ? 5 : 8).p(compact ? 10 : 13).rounded(10)
      .bg(t.surface).border_1().border_color(selected ? t.accent : t.border).border_l_4().cursor_pointer()
      .hover((s) => s.bg(t.raised))
      .on_click((_e, cx) => this.select(r.name, cx))
      .child(h_flex().gap(8).items_center()
        .child(div().w(8).h(8).rounded(4).bg(c).flex_none())
        .child(div().flex_1().min_w(0).truncate().text_size(13.5).font_semibold().text_color(t.foreground).child(r.name))
        .when(r.isPrivate, (e) => e.child(pill(t, "private", "dim")))
        .when(r.isFork, (e) => e.child(pill(t, "fork", "dim")))
        .when(r.isArchived, (e) => e.child(pill(t, "archived", "dim"))))
      .when(!compact, (e) => e.child(div().h(16).truncate().text_size(11).text_color(t.dim).child(r.description || "No description")))
      .child(h_flex().gap(8).text_size(11.5)
        .child(div().text_color(updColor).child(`Updated ${ago(r.updated)}${upd >= 1 ? " ago" : ""}`))
        .child(div().flex_1())
        .when(!!r.lang, (e) => e.child(div().text_color(t.dim).child(r.lang))))
      .child(div().truncate().text_size(11.5).text_color(gap.color).child(gap.text))
      .child(h_flex().gap(2).py(2)
        .child(stat(t, r.issues, "issues", r.issues >= 10 ? t.working : null))
        .child(stat(t, r.prs, "PRs", r.prs >= 3 ? t.working : null))
        .child(stat(t, r.stars, "stars"))
        .child(stat(t, r.forks, "forks")))
      .when(r.a.reasons.length > 0, (e) => e.child(h_flex().gap(5).overflow_hidden().children(r.a.reasons.slice(0, 3).map((x) => pill(t, x.text, x.tone)))));
  }

  // --- terminal area: the selected space's tabs ---
  terminalChip(t) {
    const node = findNode(layout(), TERMINAL);
    if (!node) return div();
    const shown = !node.hidden;
    return chip(t, "rr-terminal", "Terminal", shown, () => run("layout.toggle", { id: TERMINAL }));
  }

  renderTabs() {
    const t = theme();
    const sp = spaces().find((x) => x.active);
    const stop = (_e, cx) => cx.stop_propagation();
    const all = panes();
    const label = (tab) => {
      if (tab.named) return tab.name;
      const lead = all.find((p) => p.tab === tab.id && p.program?.agent) ?? all.find((p) => p.tab === tab.id);
      return lead?.program?.name ?? `Tab ${tab.name}`;
    };
    const dot = (status) => status === "blocked" ? t.blocked : status === "working" ? t.working : status === "done" ? t.done : null;
    const tabChip = (tab) => {
      const c = dot(tab.status);
      return h_flex().id("rr-tab-" + tab.id).h(24).px(9).gap(6).flex_none().items_center().rounded(12).text_size(11.5).cursor_pointer()
        .border_1().border_color(tab.active ? t.accent : t.border)
        .bg(tab.active ? alpha(t.accent, "26") : "#00000000")
        .text_color(tab.active ? t.foreground : t.muted)
        .hover((st) => st.bg(tab.active ? alpha(t.accent, "33") : t.hover))
        .on_click(() => run("tab.select", { id: tab.id }))
        .when(!!c, (e) => e.child(div().w(6).h(6).rounded(3).bg(c).flex_none()))
        .child(div().max_w(180).truncate().child(label(tab)))
        .when(tab.active, (e) => e.child(div().id("rr-tab-close-" + tab.id).text_color(t.dim).hover((st) => st.text_color(t.foreground))
          .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: tab.id }); }).child("✕")));
    };
    return h_flex().id("rr-tabs").size_full().px(16).gap(6).items_center().bg(t.chrome).text_size(12)
      .child(div().text_size(11).font_semibold().text_color(t.dim).flex_none().child("TERMINAL"))
      .child(div().max_w(200).truncate().text_color(t.muted).flex_none().child(sp ? sp.name + (sp.branch ? ` · ${sp.branch}` : "") : "no space"))
      .child(div().w(1).h(16).bg(t.border).flex_none())
      .child(h_flex().id("rr-tab-scroll").flex_1().min_w(0).gap(6).items_center().overflow_x_scrollbar()
        .children((sp?.tabs ?? []).filter((x) => !x.settled || x.active).map(tabChip)))
      .child(chip(t, "rr-tab-new", "+", false, () => sp
        ? openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })
        : run("space.new", {}), t.muted))
      .child(chip(t, "rr-tab-hide", "Hide", false, () => run("layout.hide", { id: TERMINAL }), t.muted));
  }

  // --- activity / errors (bottom right) ---
  renderLog() {
    const t = theme();
    const entries = shared("rr.log") ?? [];
    const err = shared("rr.error");
    const loading = isLoading();
    const color = (lv) => ({ error: t.blocked, warn: t.working, ok: t.done }[lv] ?? t.dim);
    const copyText = (err ? `Repo Radar error: ${err}\n\n` : "") +
      entries.slice().reverse().map((e) => `${clock(e.at)} [${e.level}] ${e.text}`).join("\n");
    const status = err ? { text: "Problem", c: t.blocked } : loading ? { text: "Refreshing", c: t.accent } : { text: "OK", c: t.done };
    return v_flex().id("rr-log").size_full().bg(t.chrome).text_size(12)
      .child(h_flex().h(36).flex_none().px(16).gap(8).items_center()
        .child(div().text_size(11).font_semibold().text_color(t.dim).child("ACTIVITY"))
        .child(div().w(7).h(7).rounded(4).bg(status.c).flex_none())
        .child(div().text_size(11).text_color(status.c).child(status.text))
        .child(div().flex_1())
        .when(entries.length > 0, (e) => e
          .child(chip(t, "rr-log-copy", this.copiedAt === entries[0]?.at ? "Copied" : "Copy", false, (cx) => { cx.write_to_clipboard(copyText); this.copiedAt = entries[0]?.at; cx.notify(); }, t.muted))
          .child(chip(t, "rr-log-clear", "Clear", false, (cx) => { setShared("rr.log", []); cx.notify(); }, t.muted))))
      .child(v_flex().id("rr-log-scroll").flex_1().min_h(0).overflow_y_scrollbar().px(16).pb(10).gap(4)
        .when(!!err, (e) => e.child(div().p(8).mb(4).rounded(6).bg(alpha(t.blocked, "1f")).border_1().border_color(alpha(t.blocked, "66"))
          .text_color(t.foreground).child(err)))
        .when(!entries.length, (e) => e.child(div().text_color(t.dim).child("Refreshes and problems show up here.")))
        .children(entries.map((x, i) => h_flex().id("rr-log-" + i).gap(8).items_start()
          .child(div().w(54).flex_none().text_size(11).text_color(t.dim).child(clock(x.at)))
          .child(div().flex_1().min_w(0).text_color(x.level === "info" ? t.muted : color(x.level)).child(x.text)))));
  }

  // --- detail panel ---
  renderDetail() {
    const t = theme();
    const name = shared("rr.selected");
    const data = shared("rr.data");
    const r = name && data?.repos.find((x) => x.name === name);
    if (!r) {
      return v_flex().id("rr-detail-empty").size_full().bg(t.chrome).p(20).gap(10).text_size(12).text_color(t.muted)
        .child(div().text_size(14).font_semibold().text_color(t.foreground).child("How to read the cards"))
        .child(div().child("Click a repository card to see its details here."))
        .child(div().child("The coloured dot is the attention level: red = act now, amber = look soon, blue = minor, green = fine."))
        .child(div().child(`Release gap compares the default branch with ${RELEASE_BRANCHES.join(" / ")} (first one found). ${RELEASE_DUE_AHEAD}+ commits waiting counts as a release due.`))
        .child(div().child(`"Quiet" means open work (PRs, issues, unreleased commits) and no update for ${STALE_DAYS}+ days.`))
        .child(div().child("Edit the constants at the top of mods/repo-radar/main.js to tune these rules."));
    }
    const a = assess(r);
    const det = shared("rr.detail");
    const d = det?.name === name ? det : null;
    const section = (title) => div().mt(6).text_size(11).font_semibold().text_color(t.dim).child(title.toUpperCase());
    const fact = (k, v, color) => h_flex().gap(8).text_size(12)
      .child(div().w(110).flex_none().text_color(t.dim).child(k))
      .child(div().flex_1().min_w(0).text_color(color ?? t.foreground).child(v));
    const item = (id, url, left, title, meta) => h_flex().id(id).gap(8).py(3).px(6).rounded(6).cursor_pointer().text_size(12)
      .hover((s) => s.bg(t.hover)).on_click(() => openUrl(url))
      .child(div().w(38).flex_none().text_color(t.dim).child(left))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(title))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(meta));
    return v_flex().id("rr-detail").size_full().bg(t.chrome).text_size(12)
      .child(h_flex().h(48).flex_none().px(16).gap(8).items_center()
        .child(div().w(9).h(9).rounded(5).bg(tone(t, a.level)).flex_none())
        .child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().text_color(t.foreground).child(r.name))
        .child(chip(t, "rr-open", "Open on GitHub", false, () => openUrl(r.url)))
        .child(chip(t, "rr-close", "✕", false, () => setShared("rr.selected", null), t.muted)))
      .child(v_flex().id("rr-detail-scroll").flex_1().min_h(0).overflow_y_scrollbar().px(16).pb(16).gap(6)
        .child(div().text_color(t.muted).child(r.description || "No description"))
        .child(h_flex().gap(5).flex_wrap().children(a.reasons.map((x) => pill(t, x.text, x.tone))))
        .child(section("Status"))
        .child(fact("Updated", `${ago(r.updated)}${days(r.updated) >= 1 ? " ago" : ""} (${r.updated?.slice(0, 10) ?? "?"})`))
        .child(fact("Last push", `${ago(r.pushedAt)}${days(r.pushedAt) >= 1 ? " ago" : ""}`))
        .child(fact("Latest release", r.release ? `${r.release.tag} · ${ago(r.release.at)} ago` : "none published"))
        .child(fact("Release gap", r.releaseBranch
          ? r.ahead > 0 ? `${r.releaseBranch} is ${r.ahead} commit${r.ahead > 1 ? "s" : ""} ahead of ${r.defaultBranch}${r.waitingSince ? `, oldest waiting ${ago(r.waitingSince)}` : ""}` : `${r.releaseBranch} has nothing new for ${r.defaultBranch}`
          : "no dev / v-next branch", r.ahead >= RELEASE_DUE_AHEAD ? t.blocked : null))
        .when(r.releaseBranch && r.behind > 0, (e) => e.child(fact("Back-merge", `${r.defaultBranch} is ${r.behind} commit${r.behind > 1 ? "s" : ""} ahead of ${r.releaseBranch}`)))
        .child(fact("Counts", `${r.issues} issues · ${r.prs} PRs · ${r.stars} stars · ${r.forks} forks`))
        .child(fact("About", [r.lang, r.isPrivate ? "private" : "public", r.isFork ? "fork" : null, `${r.branchCount} branches`].filter(Boolean).join(" · ")))
        .when(!d || d.loading, (e) => e.child(div().mt(8).text_color(t.dim).child("Loading details…")))
        .when(!!d?.error, (e) => e.child(div().mt(8).text_color(t.blocked).child(d.error)))
        .when(!!d?.data, (e) => {
          const x = d.data;
          e.child(section(`Open pull requests (${r.prs})`));
          if (!x.pullRequests.nodes.length) e.child(div().text_color(t.dim).child("None"));
          for (const p of x.pullRequests.nodes) e.child(item("rr-pr-" + p.number, p.url, "#" + p.number, (p.isDraft ? "[draft] " : "") + p.title, `${p.author?.login ?? "?"} · ${ago(p.updatedAt)}`));
          e.child(section(`Open issues (${r.issues})`));
          if (!x.issues.nodes.length) e.child(div().text_color(t.dim).child("None"));
          for (const p of x.issues.nodes) e.child(item("rr-is-" + p.number, p.url, "#" + p.number, p.title, `${p.author?.login ?? "?"} · ${ago(p.updatedAt)}`));
          e.child(section(`Recent commits on ${r.defaultBranch}`));
          for (const [i, c] of (x.defaultBranchRef?.target?.history?.nodes ?? []).entries()) e.child(item("rr-c-" + i, r.url + "/commits/" + r.defaultBranch, ago(c.committedDate), c.messageHeadline, c.author?.name ?? ""));
          e.child(section("Most recently active branches"));
          for (const b of x.refs.nodes) e.child(item("rr-b-" + b.name, r.url + "/tree/" + b.name, ago(b.target?.committedDate), b.name, ""));
          return e;
        }));
  }
}
