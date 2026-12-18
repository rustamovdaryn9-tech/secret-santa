import { getStore } from "@netlify/blobs";
import crypto from "node:crypto";

export const config = { path: "/api/*" };

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });

const hash = (s) => crypto.createHash("sha256").update("santa:" + s).digest("hex");

// генератор случайных чисел из «зерна»: жеребьёвка всегда одинаковая
function makeRng(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// перемешиваем и ставим по кругу, поэтому никто не вытянет сам себя
function targetOf(cfg, index) {
  const rnd = makeRng(cfg.seed);
  const order = cfg.names.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order[(order.indexOf(index) + 1) % order.length];
}

export default async (req) => {
  const route = new URL(req.url).pathname.replace(/^\/api\/?/, "");
  const store = getStore("santa");
  const cfg = await store.get("config", { type: "json" });

  if (route === "state" && req.method === "GET") {
    return json({ started: !!cfg, names: cfg ? cfg.names : [] });
  }
  if (req.method !== "POST") return json({ error: "Не найдено" }, 404);

  let body = {};
  try { body = await req.json(); } catch {}
  const isAdmin = !!cfg && typeof body.adminCode === "string" && hash(body.adminCode) === cfg.adminHash;

  // ---- участник узнаёт, кому дарить ----
  if (route === "reveal") {
    if (!cfg) return json({ error: "Игра ещё не запущена" }, 400);
    const index = Number(body.index);
    const code = String(body.code || "");
    if (!Number.isInteger(index) || index < 0 || index >= cfg.names.length) return json({ error: "Такого имени нет" }, 400);
    if (!/^\d{4}$/.test(code)) return json({ error: "Код должен состоять из 4 цифр" }, 400);

    const codes = (await store.get("codes", { type: "json" })) || {};
    if (!codes[index]) {
      codes[index] = code;
      await store.setJSON("codes", codes);
    } else if (codes[index] !== code) {
      return json({ error: "Неверный код для этого имени. Если забыл(а), попроси админа сбросить." }, 403);
    }
    return json({ target: cfg.names[targetOf(cfg, index)] });
  }

  // ---- создать игру (один раз) ----
  if (route === "admin/setup") {
    if (cfg) return json({ error: "Игра уже создана" }, 403);
    const names = [...new Set((Array.isArray(body.names) ? body.names : []).map((s) => String(s).trim()).filter(Boolean))];
    if (names.length < 3) return json({ error: "Нужно минимум 3 имени" }, 400);
    if (!/^\d{6}$/.test(String(body.adminCode || ""))) return json({ error: "Код админа должен быть из 6 цифр" }, 400);
    const seed = crypto.randomBytes(12).toString("hex");
    await store.setJSON("config", { names, seed, adminHash: hash(String(body.adminCode)) });
    await store.setJSON("codes", {});
    return json({ ok: true });
  }

  // ---- всё ниже только для админа ----
  if (!isAdmin) return json({ error: "Неверный код админа" }, 403);

  if (route === "admin/status") {
    const codes = (await store.get("codes", { type: "json" })) || {};
    return json({ rows: cfg.names.map((n, i) => ({ name: n, revealed: !!codes[i], code: codes[i] || null })) });
  }
  if (route === "admin/reset") {
    const codes = (await store.get("codes", { type: "json" })) || {};
    delete codes[Number(body.index)];
    await store.setJSON("codes", codes);
    return json({ ok: true });
  }
  if (route === "admin/restart") {
    await store.delete("config");
    await store.delete("codes");
    return json({ ok: true });
  }
  return json({ error: "Не найдено" }, 404);
};
