#!/usr/bin/env node
/*
 * Publishes today's due Reels on our Facebook page. Runs after publish.mjs as its own step, so it can never stop an Instagram post.
 *   FB_TOKEN=… FB_PAGE=<page id> MEDIA_BASE=https://… node facebook.mjs <queue dir> [--dry-run | --check]
 * --check proves that the key reaches the page and can read its Reels. It uploads and publishes nothing.
 * Picture posts are skipped: their last slide says "Länk i bion", which is wrong on Facebook.
 * FB_TOKEN is a secret: never print it, never write it to a file in the repo.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Same text as on Instagram, with a real link instead of "Länk i bion" and at most two hashtags. */
export function facebookText({ caption, link }) {
  const tags = (caption.match(/#[\p{L}\d_]+/gu) ?? []).slice(0, 2).join(" ");
  const body = caption.replace(/#[\p{L}\d_]+/gu, "").replace(/ ?Länk i bion\.?/g, "").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
  return [body, `Här är länken: ${link.replace("utm_source=instagram", "utm_source=facebook").replace("utm_content=bio-", "utm_content=post-")}`, tags].filter(Boolean).join("\n\n");
}

async function main() {
  const { FB_TOKEN, FB_PAGE, MEDIA_BASE, FB_API = "https://graph.facebook.com/v27.0", FB_UPLOAD = "https://rupload.facebook.com/video-upload/v27.0", POLL_MS = "15000" } = process.env;
  const today = process.env.TODAY ?? new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Stockholm" });
  const hour = Number(process.env.HOUR ?? new Date().toLocaleString("en-GB", { timeZone: "Europe/Stockholm", hour: "2-digit", hour12: false }));
  const queue = process.argv[2], flag = (f) => process.argv.includes(f);
  let token = FB_TOKEN;
  async function send(what, url, options) {
    const res = await fetch(url, options), json = await res.json();
    if (!res.ok || json.error || json.success === false) throw new Error(`${what}: ${json.error?.message ?? res.status}`);
    return json;
  }
  const api = (method, path, params = {}) => {
    const body = new URLSearchParams(params);
    return send(`${method} ${path}`, `${FB_API}/${path}${method === "GET" ? `?${body}` : ""}`, { method, headers: { Authorization: `Bearer ${token}` }, ...(method === "POST" && { body }) });
  };

  const due = readdirSync(queue)
    .filter((d) => existsSync(join(queue, d, "post.json")))
    .map((d) => JSON.parse(readFileSync(join(queue, d, "post.json"), "utf8")))
    .filter((p) => p.type === "reel" && p.date === today && (p.hour ?? 19) <= hour)
    .sort((a, b) => (a.hour ?? 19) - (b.hour ?? 19));
  if (!flag("--check") && !due.length) return console.log(`Facebook: no Reel due on ${today} at ${hour}:00.`);
  if (flag("--dry-run")) return due.forEach((p) => console.log(`Would publish ${p.id} on Facebook:\n${facebookText(p)}`));

  const page = await api("GET", FB_PAGE, { fields: "name,access_token" });
  if (!page.access_token) throw new Error("the key gives no access to the page");
  token = page.access_token;
  const live = (await api("GET", `${FB_PAGE}/video_reels`, { fields: "description", limit: "25" })).data;
  if (flag("--check")) return console.log(`Key works for the Facebook page ${page.name}: ${live.length} Reels readable. Nothing was published.`);

  for (const post of due) {
    if (!post.link) throw new Error(`${post.id}: no link in post.json`);
    const description = facebookText(post);
    if (live.some((v) => v.description?.trim() === description)) { console.log(`${post.id} is already on Facebook, skipped.`); continue; }
    const { video_id } = await api("POST", `${FB_PAGE}/video_reels`, { upload_phase: "start" });
    await send("upload", `${FB_UPLOAD}/${video_id}`, { method: "POST", headers: { Authorization: `OAuth ${token}`, file_url: `${MEDIA_BASE}/${post.id}/${post.video}` } });
    await api("POST", `${FB_PAGE}/video_reels`, { upload_phase: "finish", video_id, video_state: "PUBLISHED", description, ...(post.ai && { is_ai_generated: "true" }) });
    for (let n = 0; ; n++) {
      const { status } = await api("GET", video_id, { fields: "status" });
      if (status.publishing_phase?.publish_status === "published") break;
      if (["error", "expired", "upload_failed"].includes(status.video_status) || status.publishing_phase?.status === "error" || n >= 40) throw new Error(`${post.id}: Facebook did not publish the video (${status.video_status})`);
      await new Promise((r) => setTimeout(r, Number(POLL_MS)));
    }
    console.log(`${post.id} published on Facebook: https://www.facebook.com/reel/${video_id}`);
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
