/* What publish.mjs and facebook.mjs share: which posts are due, and what to do when Meta answers with an error. */

/** Swedish date and hour. TODAY and HOUR are for tests. */
export const today = process.env.TODAY ?? new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Stockholm" });
export const hour = Number(process.env.HOUR ?? new Date().toLocaleString("en-GB", { timeZone: "Europe/Stockholm", hour: "2-digit", hour12: false }));
const yesterday = new Date(Date.parse(today) - 864e5).toISOString().slice(0, 10);
const at = (p) => p.hour ?? 19;

/** Today's posts whose hour has come, and from 9 in the morning also yesterday's, in case Meta or GitHub failed then. The caller skips those that are out. */
export const isDue = (p) => (p.date === today && at(p) <= hour) || (p.date === yesterday && hour >= 9);
export const inOrder = (a, b) => a.date.localeCompare(b.date) || at(a) - at(b);

/** Reads Meta's answer. The error carries its codes and how much of the request limit is used, so that the log tells which limit or block it was. */
export async function answer(what, res) {
  const json = await res.json().catch(() => ({}));
  const e = json.error;
  if (res.ok && !e && json.success !== false) return json;
  const facts = {
    status: res.status, code: e?.code, subcode: e?.error_subcode, transient: e?.is_transient, title: e?.error_user_title, trace: e?.fbtrace_id,
    used: res.headers.get("x-app-usage"), account_used: res.headers.get("x-business-use-case-usage")?.replace(/"\d{6,}":/g, '"id":'),
  };
  const text = Object.entries(facts).filter(([, v]) => v != null).map(([k, v]) => `${k} ${v}`).join(", ");
  throw new Error(`${what}: ${e?.message ?? "no useful answer"} [${text}]`);
}

const wait = () => new Promise((r) => setTimeout(r, Number(process.env.POLL_MS ?? 15000)));

/**
 * Publishes once and never again in this run. Meta sometimes answers with an error although the post is out (30 Dec 2026),
 * so after an error it looks for the post for five minutes. isOut() must only read.
 */
export async function publishOnce(id, publish, isOut) {
  try { return await publish(); } catch (error) {
    console.log(`${id}: ${error.message}\n${id}: looking whether it is out anyway`);
    for (let n = 0; n < 20; n++) {
      await wait();
      if (await isOut().catch((e) => console.log(`${id}: could not look: ${e.message}`))) return console.log(`${id} is out in spite of the error.`);
    }
    throw new Error("not out after five minutes. A later run looks again, and tries again if it is still missing, until tomorrow night");
  }
}

/** One post after the other. One that fails makes the run red, but does not stop the next. */
export async function each(posts, where, work) {
  for (const post of posts) {
    try { await work(post); } catch (e) { console.log(`PROBLEM: ${post.id} on ${where}: ${e.message}`); process.exitCode = 1; }
  }
}
