#!/usr/bin/env node
/*
 * Publishes today's queued post on Instagram through Meta's API. Safe to run twice: a post whose caption is already live is skipped.
 *   IG_TOKEN=… MEDIA_BASE=https://… node publish.mjs <queue dir> [--dry-run]
 * IG_TOKEN is a secret: never print it, never write it to a file in the repo.
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const { IG_TOKEN, MEDIA_BASE, IG_ACCOUNT = "foraldradagar.se", IG_API = "https://graph.instagram.com", POLL_MS = "15000" } = process.env;
const [queue] = process.argv.slice(2);
const today = process.env.TODAY ?? new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Stockholm" });

async function api(method, path, params = {}) {
  const body = new URLSearchParams(params);
  const res = await fetch(`${IG_API}/${path}${method === "GET" ? `?${body}` : ""}`, {
    method,
    headers: { Authorization: `Bearer ${IG_TOKEN}` },
    ...(method === "POST" && { body }),
  });
  const json = await res.json();
  if (!res.ok || json.error) throw new Error(`${method} ${path}: ${json.error?.message ?? res.status}`);
  return json;
}

const due = readdirSync(queue)
  .filter((d) => existsSync(join(queue, d, "post.json")))
  .map((d) => JSON.parse(readFileSync(join(queue, d, "post.json"), "utf8")))
  .filter((p) => p.date === today);
if (!due.length) {
  console.log(`Nothing queued for ${today}.`);
  process.exit(0);
}
if (process.argv.includes("--dry-run")) {
  for (const p of due) console.log(`Would publish ${p.id} (${p.type}): ${p.caption.split("\n")[0]}`);
  process.exit(0);
}

const me = await api("GET", "me", { fields: "user_id,username" });
if (me.username !== IG_ACCOUNT) throw new Error(`token belongs to ${me.username}, expected ${IG_ACCOUNT}`);
const live = (await api("GET", `${me.user_id}/media`, { fields: "caption", limit: "25" })).data;

for (const post of due) {
  if (live.some((m) => m.caption?.trim() === post.caption.trim())) {
    console.log(`${post.id} is already live, skipped.`);
    continue;
  }
  const url = (f) => `${MEDIA_BASE}/${post.id}/${f}`;
  const container = (params) => api("POST", `${me.user_id}/media`, params).then((r) => r.id);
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
  const { id: mediaId } = await api("POST", `${me.user_id}/media_publish`, { creation_id: id });
  const { permalink } = await api("GET", mediaId, { fields: "permalink" });
  console.log(`${post.id} published: ${permalink}`);
}
