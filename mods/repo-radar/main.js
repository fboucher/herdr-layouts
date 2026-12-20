// Repo Radar: a card board of a GitHub owner's repositories that shows which
// ones need attention (staleness, unreleased work on dev / v-next, PRs, issues).
//
// Parts (props.part): "bar" (title, totals, refresh; also owns the fetching),
// "filters" (search, sort, filters), "grid" (cards), "detail" (selected repo).
// The parts talk through shared state, keys prefixed "rr.".
//
// Tune the attention rules here:
const RELEASE_BRANCHES = ["v-next", "next", "dev", "develop"]; // first one found is compared with the default branch
const RELEASE_DUE_AHEAD = 10; // commits waiting on the release branch before "release due"
const STALE_DAYS = 90; // days without an update before a repo with open work is "quiet"
const LEVELS = { high: 45, med: 20, low: 5 }; // attention score thresholds
const REFRESH_MS = 10 * 60 * 1000;
// Where your clones live, relative to your home folder (first match per repo wins).
const LOCAL_ROOTS = ["gh", "dev", "dev/gh", "code", "src", "projects", "Developer", "repos"];

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { checking, exec, props, shared, setShared, theme, window as win, layoutOptions, layout, run, home, spaces, openOverlay, updates } from "herdr";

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

/** Find the layout node `id` (the bottom terminal drawer) in the shown layout. */
function findNode(n, id) {
  if (!n || typeof n !== "object") return null;
  if (n.id === id) return n;
  for (const c of n.children ?? []) { const f = findNode(c, id); if (f) return f; }
  return null;
}
const termOpen = () => { const n = findNode(layout(), "term"); return !!n && !n.hidden; };

/** Local clones: { repoName: folder }, found by the "origin" remote of folders under LOCAL_ROOTS. */
async function scanLocal(owner) {
  const h = home().replace(/\\/g, "/").replace(/\/+$/, "");
  const roots = LOCAL_ROOTS.map((r) => `${h}/${r}`);
  const out = {};
  const script = 'for r in "$@"; do for d in "$r"/*/; do d="${d%/}"; [ -e "$d/.git" ] && printf "%s\\t%s\\n" "$d" "$(git -C "$d" remote get-url origin 2>/dev/null)"; done; done';
  const r = win()?.platform === "windows"
    ? await exec("pwsh", ["-NoProfile", "-Command", `foreach($r in @(${roots.map((x) => `'${x}'`).join(",")})){ if(Test-Path $r){ Get-ChildItem $r -Directory | ForEach-Object { if(Test-Path "$($_.FullName)/.git"){ "$($_.FullName)\`t$(git -C $_.FullName remote get-url origin 2>$null)" } } } }`])
    : await exec("sh", ["-c", script, "sh", ...roots]);
  for (const line of (r.stdout ?? "").split("\n")) {
    const [dir, url = ""] = line.trim().split("\t");
    if (!dir) continue;
    const m = url.match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/i);
    const name = m && m[1].toLowerCase() === owner.toLowerCase() ? m[2] : null;
    if (name && !out[name]) out[name] = dir;
  }
  return out;
}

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
    let r = await exec("gh", ["auth", "token", "--user", owner]); // the owner's own login when gh has it
    if (r.code !== 0 || !r.stdout.trim()) r = await exec("gh", ["auth", "token"]);
    if (r.code !== 0 || !r.stdout.trim()) throw new Error("gh auth token failed: " + (r.stderr || "is gh logged in?").trim());
    return (this.token = r.stdout.trim());
  }

  async gql(owner, query, variables) {
    const token = await this.auth(owner);
    const res = await fetch("https://api.github.com/graphql", {
      method: "POST",
      headers: { Authorization: "bearer " + token, "Content-Type": "application/json", "User-Agent": "herdr-repo-radar" },
      body: JSON.stringify({ query, variables }),
    });
    const body = await res.json();
    if (!body?.data) throw new Error(body?.message ?? body?.errors?.[0]?.message ?? `GitHub HTTP ${res.status}`);
    return body; // may carry partial errors (e.g. a branch that doesn't exist); callers cope
  }
}

const LIST_QUERY = `query($login:String!,$after:String){repositoryOwner(login:$login){repositories(first:40,after:$after,ownerAffiliations:OWNER,orderBy:{field:PUSHED_AT,direction:DESC}){pageInfo{hasNextPage endCursor} nodes{
  name url description isArchived isFork isPrivate pushedAt stargazerCount forkCount
  primaryLanguage{name} issues(states:OPEN){totalCount} pullRequests(states:OPEN){totalCount}
  defaultBranchRef{name target{... on Commit{committedDate}}}
  refs(refPrefix:"refs/heads/",first:50){nodes{name}}
  latestRelease{tagName publishedAt}}}}}`;

async function fetchAll(gh, owner) {
  const nodes = [];
  let after = null;
  for (let page = 0; page < 5; page++) {
    const { data } = await gh.gql(owner, LIST_QUERY, { login: owner, after });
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
      const { data } = await gh.gql(owner, q, {});
      chunk.forEach((j, k) => {
        const c = data?.[`c${k}`]?.ref?.compare;
        if (c) cmp.set(j.n.name, { ahead: c.aheadBy, behind: c.behindBy, oldest: c.commits?.nodes?.[0]?.committedDate ?? null, rbDate: data[`c${k}`]?.[`r${k}`]?.target?.committedDate ?? null });
      });
    } catch (e) { /* a failed batch just leaves those repos without a gap figure */ }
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
      if (!data || data.owner !== owner || Date.now() - data.fetchedAt > REFRESH_MS) this.refresh(cx);
      cx.timer.every(REFRESH_MS, (cx2) => this.refresh(cx2));
      if (!checking()) cx.spawn(async (cx2) => {
        try { setShared("rr.local", await scanLocal(owner)); } catch (e) { /* no clones known */ }
        cx2.notify();
      });
    }
  }

  owner() { return props()?.owner || "fboucher"; }

  refresh(cx) {
    if (shared("rr.loading")) return;
    setShared("rr.loading", true);
    setShared("rr.error", null);
    const owner = this.owner();
    cx.spawn(async (cx2) => {
      try {
        const repos = await fetchAll(this.gh, owner);
        setShared("rr.data", { owner, fetchedAt: Date.now(), repos });
      } catch (e) {
        setShared("rr.error", String(e?.message ?? e));
      } finally {
        setShared("rr.loading", false);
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
        const { data } = await this.gh.gql(owner, DETAIL_QUERY, { o: owner, n: name });
        setShared("rr.detail", { name, data: data.repository });
      } catch (e) {
        setShared("rr.detail", { name, error: String(e?.message ?? e) });
      }
    });
  }

  render(cx) {
    switch (this.part) {
      case "bar": return this.renderBar();
      case "footer": return this.renderFooter();
      case "filters": return this.renderFilters();
      case "detail": return this.renderDetail();
      default: return this.renderGrid();
    }
  }

  // --- top bar ---
  renderBar() {
    const t = theme();
    const data = shared("rr.data");
    const loading = shared("rr.loading");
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
        .child(err ? err : loading ? "Refreshing…" : data ? `Updated ${ago(new Date(data.fetchedAt).toISOString()) === "today" ? "just now" : ago(new Date(data.fetchedAt).toISOString()) + " ago"}` : ""))
      .child(chip(t, "rr-refresh", loading ? "…" : "Refresh", false, (cx) => this.refresh(cx)));
  }

  // --- footer: machine picker, terminal drawer toggle, settings ---
  renderFooter() {
    const t = theme();
    const machine = spaces().find((s) => s.active)?.machine ?? null;
    const open = termOpen();
    const icon = (name, size) => svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();
    const { app, mode } = updates();
    const update = Boolean(app?.ready || (app?.available && !(mode === "auto" && app?.downloading)));
    const btn = (id, tip, color, onClick) => h_flex().id(id).h(26).min_w(0).px(8).gap(8).items_center().rounded(7).flex_none()
      .text_size(12.5).text_color(color).cursor_pointer().tooltip(tip)
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(onClick);
    return h_flex().id("rr-footer").size_full().px(10).gap(6).items_center().bg(t.chrome).border_t(1).border_color(t.border)
      .child(btn("rr-machines", "Machines", t.muted, () => openOverlay({ mod: "sheet-side", kind: "popup", width: 220, height: 320, props: { menu: "machines" } }))
        .child(icon(machine ? "server" : "monitor", 15))
        .child(div().min_w(0).truncate().child(machine ?? "This computer"))
        .child(icon("chevron-down", 13)))
      .child(btn("rr-term", open ? "Hide the terminal" : "Show a terminal at the bottom", open ? t.accent : t.muted, () => run("layout.toggle", { id: "term" }))
        .child(icon("panel-bottom", 15))
        .child(div().child("Terminal")))
      .child(div().flex_1())
      .child(btn("rr-settings", "Settings", t.dim, () => run("app.settings")).relative()
        .child(icon("settings", 15))
        .when(update, (e) => e.child(div().absolute().top(3).right(3).size(5).rounded_full().bg(t.accent))));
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
        .child(err ? "Could not load repositories: " + err : "Loading repositories…");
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
    const fill = shared("rr.cardMode") === "fill";
    const tint = r.a.level === "ok" ? "14" : "26";
    return v_flex().id("rr-card-" + r.name).w(compact ? 258 : 300).flex_none().gap(compact ? 5 : 8).p(compact ? 10 : 13).rounded(10)
      .bg(fill ? alpha(c, tint) : t.surface).border_1().border_color(selected ? t.accent : fill ? alpha(c, "88") : t.border).border_l_4().cursor_pointer()
      .hover((s) => s.bg(fill ? alpha(c, "3d") : t.raised))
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
        .child(div().child("Attention level colours:"))
        .child(h_flex().gap(8).flex_wrap().children([["high", "act now"], ["med", "look soon"], ["low", "minor"], ["ok", "fine"]].map(([k, label]) =>
          h_flex().gap(5).items_center().child(div().w(10).h(10).rounded(5).bg(tone(t, k))).child(div().text_color(t.foreground).child(label)))))
        .child(div().mt(4).text_color(t.dim).child("Show attention as"))
        .child(h_flex().gap(6)
          .child(chip(t, "rr-mode-dot", "Dot & text", (shared("rr.cardMode") ?? "dot") !== "fill", () => setShared("rr.cardMode", "dot")))
          .child(chip(t, "rr-mode-fill", "Card colour", shared("rr.cardMode") === "fill", () => setShared("rr.cardMode", "fill"))))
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
        .when(!!shared("rr.local")?.[r.name], (e) => e.child(chip(t, "rr-term-here", "Terminal here", false, () => {
          run("tab.new", { name: r.name, folder: shared("rr.local")[r.name] });
          if (!termOpen()) run("layout.show", { id: "term" });
        }, t.done)))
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
        .child(fact("Local clone", shared("rr.local")?.[r.name] ?? "not found under ~/" + LOCAL_ROOTS.slice(0, 3).join(", ~/") + "…", shared("rr.local")?.[r.name] ? null : t.dim))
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
