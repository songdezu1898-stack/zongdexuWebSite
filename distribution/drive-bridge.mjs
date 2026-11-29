// Bridge between the local pipeline and the Google Drive relay folder (synced by Google Drive for desktop).
// ChatGPT works inside Drive; this script only moves files on the local disk. No Drive API, no credentials,
// no open ports.
//   node distribution/drive-bridge.mjs out    01: copy live-transcript Markdown (never video/audio) for ChatGPT
//   node distribution/drive-bridge.mjs in     03: copy new approved Markdown into distribution/inbox/ (candidate only)
//   node distribution/drive-bridge.mjs report 04: write publish status, failures and article links
//   node distribution/drive-bridge.mjs detect  find and remember the Drive folder
// Folder location is remembered in ~/.yuankun-seo/drive-root.txt (outside the repo).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const secrets = path.join(os.homedir(), ".yuankun-seo");
const rootFile = path.join(secrets, "drive-root.txt");
const statePath = path.join(secrets, "drive-bridge-state.json");
const D = { out: "01-直播转录待处理", review: "02-原创内容待审核", approved: "03-已授权发布队列", result: "04-发布结果与日志" };
const SRC = path.join(os.homedir(), "Documents", "Notebooklm", "直播同行监测");
const state = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, "utf8")) : { out: {}, in: {} };
const save = () => fs.writeFileSync(statePath, JSON.stringify(state, null, 1));
const hash = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex").slice(0, 16);

function detect() {
  if (fs.existsSync(rootFile)) {
    const p = fs.readFileSync(rootFile, "utf8").trim();
    if (fs.existsSync(path.join(p, D.out))) return p;
  }
  const bases = [];
  for (const L of "DEFGHIJKLMNOPQRSTUVWXYZ") for (const n of ["我的云端硬盘", "My Drive"]) bases.push(`${L}:/${n}`);
  for (const n of ["我的云端硬盘", "My Drive", "Google Drive"]) bases.push(path.join(os.homedir(), n));
  for (const b of bases) {
    if (!fs.existsSync(b)) continue;
    const stack = [[b, 0]];
    while (stack.length) {
      const [d, depth] = stack.pop();
      if (fs.existsSync(path.join(d, D.out))) { fs.mkdirSync(secrets, { recursive: true }); fs.writeFileSync(rootFile, d); return d; }
      if (depth < 2) for (const e of fs.readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) stack.push([path.join(d, e.name), depth + 1]);
    }
  }
  return null;
}

const mode = process.argv[2];
const base = detect();
if (!base) { console.log("DRIVE_NOT_READY: 未找到 Google Drive 同步目录（未登录，或“源坤”中转文件夹尚未同步到本机）"); process.exit(mode === "detect" ? 1 : 0); }
if (mode === "detect") { console.log("DRIVE_OK folder found (path stored privately)"); process.exit(0); }

if (mode === "out") {
  let n = 0;
  if (fs.existsSync(SRC)) (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      // transcripts and summaries only: Markdown, small, never media or scripts
      if (!e.name.endsWith(".md") || fs.statSync(p).size > 2e6) continue;
      const rel = path.relative(SRC, p).replaceAll(path.sep, "__");
      const h = hash(p);
      if (state.out[rel] === h) continue;
      fs.copyFileSync(p, path.join(base, D.out, rel)); state.out[rel] = h; n++;
    }
  })(SRC);
  save(); console.log(`DRIVE_OUT copied=${n}`);
}

if (mode === "in") {
  const inbox = path.join(root, "distribution/inbox");
  let n = 0;
  for (const f of fs.readdirSync(path.join(base, D.approved)).filter((x) => x.endsWith(".md"))) {
    const p = path.join(base, D.approved, f), h = hash(p);
    if (state.in[f] === h) continue;
    // slug = file name; keep it web-safe or the ingest step rejects it and says why
    fs.copyFileSync(p, path.join(inbox, f)); state.in[f] = h; n++;
  }
  // Cover images: 03/images/<slug>/cover.jpg|png (<= 5 MB). Copied next to the project, never executed.
  const imgRoot = path.join(base, D.approved, "images");
  let imgs = 0;
  if (fs.existsSync(imgRoot)) for (const slug of fs.readdirSync(imgRoot)) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) continue;
    for (const f of fs.readdirSync(path.join(imgRoot, slug))) {
      if (!/^cover.(jpg|jpeg|png)$/i.test(f)) continue;
      const src = path.join(imgRoot, slug, f);
      if (fs.statSync(src).size > 5e6) continue;
      const dest = path.join(root, "distribution/images", slug); fs.mkdirSync(dest, { recursive: true });
      const target = path.join(dest, f.toLowerCase());
      if (!fs.existsSync(target) || hash(target) !== hash(src)) { fs.copyFileSync(src, target); imgs++; }
    }
  }
  save(); console.log(`DRIVE_IN copied=${n} images=${imgs}`);
}

if (mode === "library") {
  // Full article library for ChatGPT/Codex: one folder per article with the complete body, the facts they may rely on,
  // and the adapted per-platform versions. Read-only for them; nothing is regenerated or re-published.
  const qa = JSON.parse(fs.readFileSync(path.join(root, "data/live-qa.json"), "utf8")).items.filter((i) => i.published && i.reviewStatus === "approved");
  const q = JSON.parse(fs.readFileSync(path.join(root, "data/distribution-queue.json"), "utf8")).items;
  const lib = path.join(base, "08-文章内容库"); fs.mkdirSync(lib, { recursive: true });
  const NL = "\n", idx = [];
  for (const i of qa) {
    const e = q["yk-" + i.slug], dir = path.join(lib, i.slug); fs.mkdirSync(dir, { recursive: true });
    const md = ["# " + i.question, "", "**一句话判断：** " + i.takeaway, "", i.answer, "", "## 核对要点", ...(i.decisionPoints || []).map((p, n) => (n + 1) + ". " + p), "", "---", "官网原文：https://yuankunfangwu.com/answers/" + i.slug + ".html"].join(NL);
    fs.writeFileSync(path.join(dir, "正文.md"), md, "utf8");
    fs.writeFileSync(path.join(dir, "资料.json"), JSON.stringify({ id: "yk-" + i.slug, slug: i.slug, question: i.question, takeaway: i.takeaway, category: i.category, region: i.region, keywords: i.keywords || [], datePublished: i.datePublished || i.date, dateModified: i.dateModified || i.date, url: "https://yuankunfangwu.com/answers/" + i.slug + ".html", platformStatus: e ? Object.fromEntries(Object.entries(e.platforms).map(([p, s]) => [p, s.status])) : {} }, null, 1), "utf8");
    idx.push("| " + i.slug + " | " + i.question + " | " + i.category + " | " + (i.dateModified || i.date) + " | https://yuankunfangwu.com/answers/" + i.slug + ".html |");
  }
  fs.writeFileSync(path.join(lib, "目录.md"), ["# 文章内容库（自动生成）", "", "每篇一个文件夹：正文.md（完整正文）、资料.json（编号、关键词、各平台状态）。平台适配稿在 05-平台适配稿/<slug>/。", "", "| 编号(slug) | 标题 | 分类 | 更新日期 | 官网链接 |", "|---|---|---|---|---|", ...idx].join(NL), "utf8");
  console.log("DRIVE_LIBRARY articles=" + qa.length);
}

if (mode === "plan") {
  // Adapted articles + a distribution list for the content-operations lead. Read-only for ChatGPT: edits to 05 are not read back.
  const rd = (p, d) => { try { return JSON.parse(fs.readFileSync(path.join(root, p), "utf8")); } catch { return d; } };
  const q = rd("data/distribution-queue.json", { items: {} }), control = rd("data/distribution-control.json", {});
  const six = control.draftPlatforms || ["weixin", "zhihu", "sohu", "baijiahao", "toutiao", "weibo"];
  const cap = control.dailyDraftCap || 2;
  const out5 = path.join(base, "05-平台适配稿");
  fs.mkdirSync(out5, { recursive: true });
  const NL = "\n";
  const rows = [], perPlatform = {};
  let copied = 0;
  for (const e of Object.values(q.items)) {
    for (const pid of six) {
      const s = e.platforms[pid]; if (!s || s.status === "skipped") continue;
      const src = path.join(root, s.file);
      if (fs.existsSync(src)) {
        const dest = path.join(out5, e.slug); fs.mkdirSync(dest, { recursive: true });
        const target = path.join(dest, `${pid}.md`);
        const body = fs.readFileSync(src, "utf8");
        if (!fs.existsSync(target) || fs.readFileSync(target, "utf8") !== body) { fs.writeFileSync(target, body, "utf8"); copied++; }
      }
      let when = "";
      if (s.status === "pending" || s.status === "needs_update") {
        const n = perPlatform[pid] = (perPlatform[pid] || 0) + 1;
        const d = new Date(Date.now() + Math.floor((n - 1) / cap) * 864e5); when = d.toISOString().slice(0, 10);
      }
      rows.push(`| ${e.title} | ${pid} | ${s.title || ""} | ${s.status} | ${when} | ${e.sourceUrl} |`);
    }
  }
  const L = ["# 分发清单（自动生成）", "", `生成时间：${new Date().toISOString()}`, `范围：${six.join("、")}；每平台每天最多 ${cap} 篇草稿；总开关：${control.enabled ? "开启" : "关闭"}`, "",
    "适配稿在同目录各文章文件夹内（<文章编号>/<平台>.md）。status：synced_draft=草稿已同步；pending=排队；预计日期是按每日上限推算的最早日期，仅供参考。", "",
    "| 文章 | 平台 | 平台标题 | 状态 | 预计同步日期 | 官网原文 |", "|---|---|---|---|---|---|", ...rows].join(NL);
  fs.writeFileSync(path.join(out5, "分发清单.md"), L, "utf8");
  console.log(`DRIVE_PLAN rows=${rows.length} files_updated=${copied}`);
}

if (mode === "report") {
  const rd = (p, d) => { try { return JSON.parse(fs.readFileSync(path.join(root, p), "utf8")); } catch { return d; } };
  const q = rd("data/distribution-queue.json", { items: {} }), control = rd("data/distribution-control.json", {});
  const intake = rd("data/intake-report.json", []), qa = rd("data/live-qa.json", { items: [] });
  const tail = (p, n) => { try { return fs.readFileSync(p, "utf8").trim().split("\n").slice(-n); } catch { return ["（无日志）"]; } };
  const day = new Date().toISOString().slice(0, 10);
  const tally = {}, rows = [];
  for (const e of Object.values(q.items)) for (const [pid, s] of Object.entries(e.platforms)) {
    tally[s.status] = (tally[s.status] || 0) + 1;
    if (!["pending", "skipped"].includes(s.status)) rows.push(`| ${e.title} | ${e.sourceUrl} | ${pid} | ${s.status} | ${s.updatedAt || ""} | ${(s.note || "").replace(/\|/g, "/").slice(0, 140)} |`);
  }
  const published = qa.items.filter((i) => i.published === true && i.reviewStatus === "approved").length;
  const candidates = qa.items.filter((i) => i.reviewStatus === "candidate").length;
  const L = [`# 运行状态与发布结果（${new Date().toISOString()}）`, "",
    "本文件由本地程序自动写入，供内容运营（ChatGPT）读取。", "",
    "## 开关", `- 自动分发总开关：${control.enabled ? "开启" : "关闭"}；模式：${control.mode}`, `- 官网自动发布：${control.autoPublishSite ? "开启" : "关闭"}`, "",
    "## 内容", `- 官网已发布问答数据：${published} 篇；候选（待审核）：${candidates} 篇`, "",
    "## 最近接收结果（03 目录 → 本地）", ...(intake.length ? ["| 时间 | 文件 | 结果 | 原因 |", "|---|---|---|---|", ...intake.slice(-15).map((i) => `| ${i.at} | ${i.file} | ${i.result} | ${(i.reasons || []).join("；")} |`)] : ["- 暂无"]), "",
    "说明：rejected 的文件已被退回，请按原因修改后用新的文件名重新放入 03；duplicate 表示与已有文章重复，无需处理。", "",
    "## 多平台草稿同步", ...(rows.length ? ["| 文章 | 官网链接 | 平台 | 状态 | 时间 | 说明 |", "|---|---|---|---|---|---|", ...rows] : ["- 暂无已处理的平台"]), "",
    `汇总：${JSON.stringify(tally)}`, "",
    "状态含义：synced_draft=草稿已进入平台草稿箱（未公开）；needs_login=浏览器扩展未连接或平台登录过期；failed=同步失败；pending=排队中；skipped=按主题不分发。", "",
    "## 正式发布记录（与草稿同步分开）",
    ...(() => {
      const pub = Object.values(q.items).flatMap((e) => Object.entries(e.platforms).filter(([, s]) => s.publish).map(([pid, s]) => `| ${e.title} | ${pid} | ${s.publish.status} | ${s.publish.at || ""} | ${s.publish.url || ""} | ${s.publish.egress || "未验证"} | ${(s.publish.error || "").slice(0, 100)} |`));
      return pub.length ? ["| 文章 | 平台 | 状态 | 发布时间 | 真实文章链接 | 网络出口验证 | 失败原因 |", "|---|---|---|---|---|---|---|", ...pub] : ["- 暂无正式发布记录。目前所有平台均只同步到草稿箱，没有任何内容被正式发布。"];
    })(), "",
    "## 网络出口验证", `- ${control.egressVerified ? `已验证：${control.egressVerified}` : "尚未确认国内平台请求的真实国内出口；确认前不进行正式发布。"}`, "",
    "## 桥接服务（最近 5 条）", ...tail(path.join(secrets, "bridge.log"), 5).map((l) => `- ${l}`), "",
    "## 自动任务日志（最近 8 条）", ...tail(path.join(root, "distribution/logs/automation.log"), 8).map((l) => `- ${l.slice(0, 300)}`), "",
    "synced_draft 不代表已发布、已收录或被 AI 引用；平台公开链接需发布后回填。"];
  fs.writeFileSync(path.join(base, D.result, "latest-status.md"), L.join("\n"), "utf8");
  fs.writeFileSync(path.join(base, D.result, `log-${day}.md`), L.join("\n"), "utf8");
  // Heartbeat: a tiny file rewritten on every run. If ChatGPT sees a recent "at" here, the cloud copy is fresh and the
  // local task runner is alive; if it is old, the computer is off, asleep, or Google Drive desktop is not syncing.
  fs.writeFileSync(path.join(base, D.result, "心跳.json"), JSON.stringify({
    at: new Date().toISOString(), note: "本地任务每 5 分钟刷新一次；超过 15 分钟没有更新，说明电脑关机/休眠或 Google Drive 桌面版未同步",
    controlSwitch: control.enabled, mode: control.mode, autoPublishSite: !!control.autoPublishSite, tally,
    lastTaskReceipt: (() => { try { const d = path.join(base, D.result, "任务回执"); return fs.readdirSync(d).map((f) => ({ f, t: fs.statSync(path.join(d, f)).mtimeMs })).sort((a, b) => b.t - a.t)[0]?.f || null; } catch { return null; } })()
  }, null, 1), "utf8");
  // Markdown twins for connectors that cannot read JSON well: heartbeat and a rolling list of recent receipts.
  const hb = JSON.parse(fs.readFileSync(path.join(base, D.result, "心跳.json"), "utf8"));
  fs.writeFileSync(path.join(base, D.result, "心跳.md"), ["# 心跳（本地任务每 5 分钟刷新）", "", `- 最近刷新(UTC)：**${hb.at}**`, "- 判断：这个时间距现在不超过 15 分钟，说明电脑开机、任务在跑、Google Drive 已同步；超过 15 分钟说明电脑关机/休眠或 Drive 桌面版未同步。", `- 草稿分发总开关：${hb.controlSwitch ? "开" : "关"}（模式 ${hb.mode}）；官网自动部署：${hb.autoPublishSite ? "开" : "关"}`, `- 队列统计：${JSON.stringify(hb.tally)}`, `- 最近一份任务回执：${hb.lastTaskReceipt || "无"}`].join("\n"), "utf8");
  try {
    const rd = path.join(base, D.result, "任务回执");
    const recent = fs.readdirSync(rd).filter((f) => f.endsWith(".json")).map((f) => ({ f, t: fs.statSync(path.join(rd, f)).mtimeMs })).sort((a, b) => b.t - a.t).slice(0, 20);
    const rows = recent.map(({ f }) => { try { const r = JSON.parse(fs.readFileSync(path.join(rd, f), "utf8")); return `| ${r.at} | ${r.id} | ${r.action || ""} | ${r.status} | ${(r.reason || "").slice(0, 80)} |`; } catch { return `| | ${f} | | 无法读取 | |`; } });
    fs.writeFileSync(path.join(rd, "最近回执.md"), ["# 最近 20 条任务回执（自动生成）", "", "| 时间(UTC) | 任务编号 | 操作 | 结果 | 原因 |", "|---|---|---|---|---|", ...rows].join("\n"), "utf8");
  } catch { /* no receipts yet */ }
  console.log(`DRIVE_REPORT written tally=${JSON.stringify(tally)}`);
}
