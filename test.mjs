/* node --test test.mjs   Runs both scripts against a pretend Meta on this computer. It needs no key and publishes nothing. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const queue = mkdtempSync(join(tmpdir(), "queue-"));
const link = (id) => `https://foraldradagar.se/?utm_source=instagram&utm_content=bio-${id}`;
const add = (id, date, more) => { mkdirSync(join(queue, id)); writeFileSync(join(queue, id, "post.json"), JSON.stringify({ id, date, type: "pictures", caption: `Vad svarade du?\n\nPost ${id}`, link: link(id), images: [{ file: "1.jpg", alt: "a" }, { file: "2.jpg", alt: "b" }], facebook: { file: "f.jpg", alt: "f" }, ...more })); };
add("A", "2027-01-10"); add("B", "2027-01-11"); add("C", "2027-01-12");
add("R", "2027-01-20", { type: "reel", video: "r.mp4", cover: "r.jpg", facebook: "f.mp4" });

const blocked = { status: 403, body: { error: { message: "Application request limit reached", code: 4, error_subcode: 2207051, is_transient: false, fbtrace_id: "T" } } };
/** state.out: texts that are out. state.mode: "ok", "error-but-out", "error" (fails once per post), "late" (error, shown after the third look). */
async function run(script, state, day, hour) {
  let looks = 0, text = {}, late = null, n = 0;
  const publish = (caption) => {
    state.tries++;
    if (state.mode === "ok") { state.out.push(caption); return { body: { id: "9" } }; }
    if (state.mode === "error-but-out") state.out.push(caption);
    if (state.mode === "late") { late = caption; looks = 0; }
    return blocked;
  };
  const server = createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    const url = new URL(req.url, "http://x"), p = url.pathname, form = Object.fromEntries(new URLSearchParams(raw));
    const list = (field) => { if (late && ++looks > 3) { state.out.push(late); late = null; } return { body: { data: state.empty ? [] : ["old post", ...state.out].map((t) => ({ [field]: t })) } }; };
    let r = { body: { id: "1", status_code: "FINISHED" } };
    if (p.endsWith("/assigned_instagram_accounts")) r = { body: { data: [{ id: "77", username: "foraldradagar.se" }] } };
    else if (p === "/88") r = { body: { name: "Page", access_token: "page" } };
    else if (p === "/88/posts") r = list("message");
    else if (p === "/88/video_reels" && req.method === "GET") r = { body: { data: [] } };
    else if (p === "/88/video_reels") r = form.upload_phase === "start" ? { body: { video_id: "5" } } : publish(form.description);
    else if (p === "/5") r = { body: { success: true, status: { publishing_phase: { publish_status: "published" } } } };
    else if (p === "/88/feed") r = publish(form.message);
    else if (p === "/77/media" && req.method === "GET") r = list("caption");
    else if (p === "/77/media") { const id = `c${++n}`; text[id] = form.caption; r = { body: { id } }; }
    else if (p === "/77/media_publish") r = publish(text[form.creation_id]);
    res.writeHead(r.status ?? 200, { "Content-Type": "application/json", "x-app-usage": '{"call_count":3}' }).end(JSON.stringify(r.body));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const env = { PATH: process.env.PATH, TODAY: day, HOUR: String(hour), POLL_MS: "1", MEDIA_BASE: "http://x", IG_API: base, FB_API: base, FB_UPLOAD: base, FB_PAGE: "88", IG_TOKEN: "SECRET", FB_TOKEN: "SECRET" };
  const child = spawn(process.execPath, [join(import.meta.dirname, script), queue], { env });
  let log = ""; child.stdout.on("data", (d) => log += d); child.stderr.on("data", (d) => log += d);
  const code = await new Promise((r) => child.on("close", r));
  server.close();
  assert.ok(!log.includes("SECRET"));
  return { code, log };
}
const fresh = (mode, more) => ({ out: [], tries: 0, mode, ...more });
const count = (s, id) => s.out.filter((t) => t.includes(`Post ${id}`)).length;

for (const script of ["publish.mjs", "facebook.mjs"]) {
  test(`${script}: publishes once, and later runs skip it`, async () => {
    const s = fresh("ok");
    for (const [d, h] of [["2027-01-10", 18], ["2027-01-10", 19], ["2027-01-10", 22], ["2027-01-11", 10]]) assert.equal((await run(script, s, d, h)).code, 0);
    assert.equal(count(s, "A"), 1); assert.equal(s.tries, 1);
  });
  for (const mode of ["error-but-out", "late"]) test(`${script}: ${mode}: green, and never again`, async () => {
    const s = fresh(mode), first = await run(script, s, "2027-01-10", 19);
    assert.equal(first.code, 0, first.log); assert.match(first.log, /code 4, subcode 2207051/); assert.match(first.log, /call_count/);
    s.mode = "ok"; await run(script, s, "2027-01-10", 20); await run(script, s, "2027-01-11", 10);
    assert.equal(count(s, "A"), 1); assert.equal(s.tries, 1);
  });
  test(`${script}: really missing: red, one try a run, goes out next day with today's, then gives up`, async () => {
    const s = fresh("error"), first = await run(script, s, "2027-01-10", 19);
    assert.equal(first.code, 1); assert.match(first.log, /PROBLEM: A/); assert.equal(s.tries, 1);
    s.mode = "ok";
    await run(script, s, "2027-01-11", 4); assert.equal(count(s, "A"), 0, "not at night");
    await run(script, s, "2027-01-11", 19); assert.deepEqual([count(s, "A"), count(s, "B")], [1, 1]);
    const t = fresh("ok"); await run(script, t, "2027-01-12", 19); assert.deepEqual([count(t, "A"), count(t, "B"), count(t, "C")], [0, 1, 1]);
  });
  test(`${script}: yesterday's failure does not stop today's post`, async () => {
    const s = fresh("error"), r = await run(script, s, "2027-01-11", 19);
    assert.equal(s.tries, 2); assert.equal(r.code, 1); assert.match(r.log, /PROBLEM: B/);
  });
  test(`${script}: publishes nothing when Meta shows an empty list`, async () => {
    const s = fresh("ok", { empty: true }), r = await run(script, s, "2027-01-10", 19);
    assert.equal(s.tries, 0); assert.equal(r.code, 1);
  });
  test(`${script}: videos`, async () => {
    const s = fresh("error-but-out"), r = await run(script, s, "2027-01-20", 19); assert.equal(r.code, 0, r.log);
    await run(script, s, "2027-01-21", 12); assert.equal(s.tries, 1); assert.equal(count(s, "R"), 1);
  });
}
test("no two posts in the queue start alike", () => {
  const dir = join(import.meta.dirname, "queue"), starts = readdirSync(dir).filter((d) => existsSync(join(dir, d, "post.json"))).map((d) => JSON.parse(readFileSync(join(dir, d, "post.json"), "utf8")).caption.replace(/\s+/g, " ").trim().slice(0, 100));
  assert.equal(new Set(starts).size, starts.length);
});
