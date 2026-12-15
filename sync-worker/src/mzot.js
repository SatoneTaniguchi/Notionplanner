// 集中タイマー（minee）の実績をサーバーで記録する（2026-12-15）
//
//  アプリを閉じている間も、区切り（25分など）を過ぎて作業を続けた分を記録できるように、
//  サーバーが1分ごとにタスクの「(C)手入力実績時間_out」へ書き足す。止めるのはアプリ（通知のタップ・止めるボタン）。
//
//  POST /mzot（本人確認は gtoken）
//   op:'add'  tid, h          … タスクの実績に h 時間を足す（アプリの記録もここを通すと、端末とサーバーの書き込みがぶつからない）
//   op:'arm'  tid, base, cap  … base（区切りの時刻 ms）から最大 cap ms まで、続けた分をサーバーが数える
//   op:'stop' at              … at までの分を書いて数えるのをやめる
//   どれも { ok, tid, total }（total＝そのタスクの実績の合計・時間）を返す
//  数えている状態は kv 'mzot'（{tid, base, cap, last}）。
import { kvGet, kvSet } from './gcal.js';

const P = '(C)手入力実績時間_out';
const r4 = x => Math.round(x * 10000) / 10000;

async function addHours(env, tid, h) {
  const row = await env.DB.prepare("SELECT v, u FROM items WHERE g = 't' AND n = ?1").bind(String(tid)).first();
  if (!row || row.v == null) return null;
  let t; try { t = JSON.parse(row.v); } catch (e) { return null; }
  if (!t || typeof t !== 'object') return null;
  const total = r4((parseFloat(t[P]) || 0) + (h > 0 ? h : 0));
  if (h > 0) {
    t[P] = total;
    const now = Date.now(), u = Math.max(now, (row.u || 0) + 1);
    await env.DB.prepare("UPDATE items SET v = ?1, u = ?2, s = ?3 WHERE g = 't' AND n = ?4").bind(JSON.stringify(t), u, now, String(tid)).run();
  }
  return total;
}

async function getState(env) { try { const v = await kvGet(env, 'mzot'); return v ? JSON.parse(v) : null; } catch (e) { return null; } }

// state の last から upTo までを書く（区切り〜区切り＋cap の間だけ）
async function flush(env, s, upTo) {
  const from = Math.max(s.last || s.base, s.base), to = Math.min(upTo, s.base + s.cap);
  let total = null;
  if (to - from >= 1000) { total = await addHours(env, s.tid, (to - from) / 3600000); s.last = to; }
  return { total, done: upTo >= s.base + s.cap };
}

export async function mzotTick(env) {
  const s = await getState(env); if (!s) return;
  const now = Date.now(); if (now < s.base + 30000) return;
  const r = await flush(env, s, now);
  await kvSet(env, 'mzot', r.done ? null : JSON.stringify(s));
}

export async function mzotHandle(env, body) {
  const op = String(body.op || '');
  if (op === 'add') {
    const h = Number(body.h) || 0;
    if (!body.tid || !(h > 0) || h > 12) return { status: 400, data: { error: 'bad' } };
    const total = await addHours(env, body.tid, h);
    return total == null ? { status: 404, data: { error: 'no_task' } } : { status: 200, data: { ok: true, tid: body.tid, total } };
  }
  const now = Date.now(), at = Math.min(Number(body.at) || now, now);
  let s = await getState(env), total = null;
  if (op === 'arm') {
    const tid = String(body.tid || ''), base = Number(body.base) || 0, cap = Math.min(Number(body.cap) || 7200000, 4 * 3600000);
    if (!tid || !base) return { status: 400, data: { error: 'bad' } };
    if (s && s.tid === tid && s.base === base) { s.cap = cap; await kvSet(env, 'mzot', JSON.stringify(s)); }
    else {
      if (s) { const r = await flush(env, s, at); if (r.total != null) total = r.total; }   // 前のぶんを締める
      const exists = await addHours(env, tid, 0);
      if (exists == null) { await kvSet(env, 'mzot', null); return { status: 404, data: { error: 'no_task' } }; }
      s = { tid, base, cap, last: base };
      await kvSet(env, 'mzot', JSON.stringify(s));
    }
    return { status: 200, data: { ok: true, tid, total: await addHours(env, tid, 0) } };
  }
  if (op === 'stop') {
    if (!s) return { status: 200, data: { ok: true, tid: null, total: null } };
    await flush(env, s, at);
    await kvSet(env, 'mzot', null);
    return { status: 200, data: { ok: true, tid: s.tid, total: await addHours(env, s.tid, 0) } };
  }
  if (op === 'status') return { status: 200, data: { ok: true, state: s } };
  return { status: 400, data: { error: 'bad op' } };
}
