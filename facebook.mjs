#!/usr/bin/env node
/*
 * Publishes today's due posts, and yesterday's if they are missing, on our Facebook page. Runs after publish.mjs as its own step, so it can never stop an Instagram post.
 *   FB_TOKEN=… FB_PAGE=<page id> MEDIA_BASE=https://… node facebook.mjs <queue dir> [--dry-run | --check]
 * post.facebook is what differs from Instagram, where the ending says "Länk i bion": the video, or the last picture.
 * --check proves that the key reaches the page and tells which of today's posts are already there. It uploads and publishes nothing.
 * FB_TOKEN is a secret: never print it, never write it to a file in the repo.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { answer, each, inOrder, isDue, publishOnce, today, hour } from "./meta.mjs";

const facebookLink = (link) => link.replace("utm_source=instagram", "utm_source=facebook").replace("utm_content=bio-", "utm_content=post-");
/** Same text as on Instagram, with a real link instead of "Länk i bion" and at most two hashtags. */
export function facebookText({ caption, link }) {
  const tags = (caption.match(/#[\p{L}\d_]+/gu) ?? []).slice(0, 2).join(" ");
  const body = caption.replace(/#[\p{L}\d_]+/gu, "").replace(/ ?Länk i bion\.?/g, "").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
  return [body, link && `Här är länken: ${facebookLink(link)}`, tags].filter(Boolean).join("\n\n");
}

async function main() {
  const { FB_TOKEN, FB_PAGE, MEDIA_BASE, FB_API = "https://graph.facebook.com/v27.0", FB_UPLOAD = "https://rupload.facebook.com/video-upload/v27.0", POLL_MS = "15000" } = process.env;
  const queue = process.argv[2], flag = (f) => process.argv.includes(f);
  let token = FB_TOKEN;
  async function send(what, url, options) {
    return answer(what, await fetch(url, options));
  }
  const api = (method, path, params = {}) => {
    const body = new URLSearchParams(params);
    return send(`${method} ${path}`, `${FB_API}/${path}${method === "GET" ? `?${body}` : ""}`, { method, headers: { Authorization: `Bearer ${token}` }, ...(method === "POST" && { body }) });
  };

  const due = readdirSync(queue)
    .filter((d) => existsSync(join(queue, d, "post.json")))
    .map((d) => JSON.parse(readFileSync(join(queue, d, "post.json"), "utf8")))
    .filter(isDue)
    .sort(inOrder);
  if (!flag("--check") && !due.length) return console.log(`Facebook: nothing due on ${today} at ${hour}:00.`);
  if (flag("--dry-run")) return due.forEach((p) => console.log(`Would publish ${p.id} on Facebook:\n${facebookText(p)}`));

  const page = await api("GET", FB_PAGE, { fields: "name,access_token" });
  if (!page.access_token) throw new Error("the key gives no access to the page");
  token = page.access_token;
  const texts = async (edge, field) => (await api("GET", `${FB_PAGE}/${edge}`, { fields: field, limit: "25" })).data.map((x) => x[field] ?? "");
  const look = async () => ({ reels: await texts("video_reels", "description"), posts: await texts("posts", "message") });
  const flat = (s) => s.replace(/\s+/g, " ").trim();
  /** The link is unique per post, and still there if Facebook changes the spacing. */
  const shows = ({ reels, posts }, p) => [...reels, ...posts].some((t) => (p.link && t.includes(facebookLink(p.link))) || flat(t) === flat(facebookText(p)));
  /** The page has posts, so an empty answer is a fault and must not be read as "nothing is out". */
  const isLive = async (p) => {
    const now = await look();
    if (!now.reels.length && !now.posts.length) throw new Error("Facebook shows no posts at all, so nothing is published");
    return shows(now, p);
  };
  if (flag("--check")) {
    const now = await look();
    console.log(`Key works for the Facebook page ${page.name}: ${now.reels.length} Reels and ${now.posts.length} posts readable. Nothing was published.`);
    return due.forEach((p) => console.log(`${p.id}: ${shows(now, p) ? "already on Facebook" : "not on Facebook yet"}`));
  }

  await each(due, "Facebook", async (post) => {
    const says = JSON.stringify([post.caption, post.images?.at(-1).alt]);
    if (/länk i bion/i.test(says) && !(post.link && post.facebook)) throw new Error(`${post.id}: no link or no Facebook version in post.json`);
    const description = facebookText(post);
    if (await isLive(post)) return console.log(`${post.id} is already on Facebook, skipped.`);
    if (post.type === "pictures") {
      const media = {};
      const images = [...post.images.slice(0, post.facebook ? -1 : undefined), ...(post.facebook ? [post.facebook] : [])];
      for (const [i, { file, alt }] of images.entries()) {
        const { id } = await api("POST", `${FB_PAGE}/photos`, { url: `${MEDIA_BASE}/${post.id}/${file}`, published: "false", alt_text_custom: alt });
        media[`attached_media[${i}]`] = JSON.stringify({ media_fbid: id });
      }
      if (await isLive(post)) return console.log(`${post.id} came on Facebook meanwhile, skipped.`);
      const done = await publishOnce(post.id, () => api("POST", `${FB_PAGE}/feed`, { message: description, ...media }), () => isLive(post));
      if (done) console.log(`${post.id} published on Facebook: https://www.facebook.com/${done.id}`);
      return;
    }
    const { video_id } = await api("POST", `${FB_PAGE}/video_reels`, { upload_phase: "start" });
    await send("upload", `${FB_UPLOAD}/${video_id}`, { method: "POST", headers: { Authorization: `OAuth ${token}`, file_url: `${MEDIA_BASE}/${post.id}/${post.facebook ?? post.video}` } });
    if (await isLive(post)) return console.log(`${post.id} came on Facebook meanwhile, skipped.`);
    const done = await publishOnce(post.id, () => api("POST", `${FB_PAGE}/video_reels`, { upload_phase: "finish", video_id, video_state: "PUBLISHED", description, ...(post.ai && { is_ai_generated: "true" }) }), () => isLive(post));
    if (!done) return;
    for (let n = 0; ; n++) {
      const { status } = await api("GET", video_id, { fields: "status" });
      if (status.publishing_phase?.publish_status === "published") break;
      if (["error", "expired", "upload_failed"].includes(status.video_status) || status.publishing_phase?.status === "error" || n >= 40) throw new Error(`${post.id}: Facebook did not publish the video (${status.video_status})`);
      await new Promise((r) => setTimeout(r, Number(POLL_MS)));
    }
    console.log(`${post.id} published on Facebook: https://www.facebook.com/reel/${video_id}`);
  });
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
