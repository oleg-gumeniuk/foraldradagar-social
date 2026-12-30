#!/usr/bin/env node
/*
 * Publishes today's queued posts whose hour has come (post.hour, Swedish time, 19 if not given), and yesterday's if they are missing, on Instagram through Meta's API. Safe to run twice: a post whose text starts like one that is live is skipped.
 *   IG_TOKEN=… MEDIA_BASE=https://… node publish.mjs <queue dir> [--dry-run | --check]
 * --check rehearses: right account, and Instagram accepts the files of every post still to come (FROM/TO=YYYY-MM-DD: only those). It never publishes.
 * IG_TOKEN is a secret: never print it, never write it to a file in the repo.
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { answer, each, inOrder, isDue, publishOnce, today, hour } from "./meta.mjs";

const { IG_TOKEN, MEDIA_BASE, IG_ACCOUNT = "foraldradagar.se", IG_API = "https://graph.facebook.com/v27.0", POLL_MS = "15000" } = process.env;
const [queue] = process.argv.slice(2);

async function api(method, path, params = {}) {
  const body = new URLSearchParams(params);
  const res = await fetch(`${IG_API}/${path}${method === "GET" ? `?${body}` : ""}`, {
    method,
    headers: { Authorization: `Bearer ${IG_TOKEN}` },
    ...(method === "POST" && { body }),
  });
  return answer(`${method} ${path}`, res);
}

async function account() {
  const { data } = await api("GET", "me/assigned_instagram_accounts", { fields: "id,username" });
  const found = data.find((a) => a.username === IG_ACCOUNT);
  if (!found) throw new Error(`token does not reach ${IG_ACCOUNT}`);
  return found.id;
}
/** The newest posts. The account has posts, so an empty answer is a fault and must not be read as "nothing is out". */
const recent = async (ig) => (await api("GET", `${ig}/media`, { fields: "caption", limit: "25" })).data;
/** The start is enough, so that a typo corrected on Instagram further down does not make the post go out again. No two posts in the queue may start alike; test.mjs checks that. */
const start = (caption = "") => caption.replace(/\s+/g, " ").trim().slice(0, 100);
const isLive = async (ig, post) => {
  const live = await recent(ig);
  if (!live?.length) throw new Error("Instagram shows no posts at all, so nothing is published");
  return live.some((m) => start(m.caption) === start(post.caption));
};

/** Uploads a post to a container that is ready to publish. Nothing is visible until media_publish; unused containers expire in 24 h. */
async function prepare(ig, post) {
  const url = (f) => `${MEDIA_BASE}/${post.id}/${f}`;
  const container = (params) => api("POST", `${ig}/media`, params).then((r) => r.id);
  const top = { caption: post.caption, ...(post.ai && { is_ai_generated: "true" }) };
  let id;
  if (post.type === "reel") {
    id = await container({ ...top, media_type: "REELS", video_url: url(post.video), cover_url: url(post.cover), share_to_feed: "true" });
  } else if (post.images.length === 1) {
    id = await container({ ...top, image_url: url(post.images[0].file), alt_text: post.images[0].alt });
  } else {
    const children = [];
    for (const i of post.images) children.push(await container({ image_url: url(i.file), alt_text: i.alt, is_carousel_item: "true" }));
    id = await container({ ...top, media_type: "CAROUSEL", children: children.join(",") });
  }
  for (let n = 0; ; n++) {
    const { status_code } = await api("GET", id, { fields: "status_code" });
    if (status_code === "FINISHED") break;
    if (status_code !== "IN_PROGRESS" || n >= 40) throw new Error(`${post.id}: Instagram could not process the files (${status_code})`);
    await new Promise((r) => setTimeout(r, Number(POLL_MS)));
  }
  return id;
}

const queued = readdirSync(queue)
  .filter((d) => existsSync(join(queue, d, "post.json")))
  .map((d) => JSON.parse(readFileSync(join(queue, d, "post.json"), "utf8")))
  .filter((p) => p.only !== "facebook");

if (process.argv.includes("--check")) {
  const ig = await account();
  console.log(`Token works for ${IG_ACCOUNT}: ${(await recent(ig)).length} recent posts readable.`);
  const from = process.env.FROM || today, to = process.env.TO || "9999";
  for (const post of queued.filter((p) => p.date >= from && p.date <= to).sort((a, b) => a.date.localeCompare(b.date))) {
    await prepare(ig, post);
    console.log(`${post.id} (${post.date}): files accepted.`);
  }
  console.log("Nothing was published.");
  process.exit(0);
}

const due = queued.filter(isDue).sort(inOrder);
if (!due.length) {
  console.log(`Nothing due on ${today} at ${hour}:00.`);
  process.exit(0);
}
if (process.argv.includes("--dry-run")) {
  for (const p of due) console.log(`Would publish ${p.id} (${p.type}): ${p.caption.split("\n")[0]}`);
  process.exit(0);
}

const ig = await account();
await each(due, "Instagram", async (post) => {
  if (await isLive(ig, post)) return console.log(`${post.id} is already live, skipped.`);
  const container = await prepare(ig, post);
  if (await isLive(ig, post)) return console.log(`${post.id} went live meanwhile, skipped.`);
  const isOut = async () => (await api("GET", container, { fields: "status_code" })).status_code === "PUBLISHED" || isLive(ig, post);
  const done = await publishOnce(post.id, () => api("POST", `${ig}/media_publish`, { creation_id: container }), isOut);
  if (!done) return;
  const { permalink } = await api("GET", done.id, { fields: "permalink" }).catch(() => ({}));
  console.log(`${post.id} published: ${permalink ?? done.id}`);
});
