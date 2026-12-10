// 毎日の自動バックアップと、保存容量の見守り（2026-12-10）
//
//  ・バックアップ先は別の D1 データベース「notiontodo-backup」（binding: BK）。本体の DB が壊れたり、
//    間違って消したりしても、ここから戻せる。30日分を残す（D1 自体の巻き戻し＝7日 より長く）。
//  ・1日1回、日本時間の朝4時以降に作る。無料枠の CPU 時間（1回10ms）を超えないよう、
//    毎分の Cron で「表の500行ずつ」を少しずつ写す（数分で終わる）。進み具合は kv の bk_job。
//  ・写すもの：items（タスク・勤怠・日課・設定）、npages / ndbs（プロジェクト・ごほうび・コイン）、gmap（Google の予定との対応）。
//    写さないもの：kv（Google の許可などの秘密）、oauth（AI の鍵）。これらは無くなっても入れ直せば済む。
//  ・保存容量：無料枠は 1つの DB が 500MB まで。毎日の大きさを kv の bk_status に入れ、90% を超えたら warn=true（2026-12-10 に70%→90%）。
//    アプリは同期のたびにこれを受け取り、超えていれば知らせる。
//
//  戻し方（Claude に頼めばやる）：notiontodo-backup の snaps 表から day を選び、tbl ごとに data（JSON の配列）を元の表へ入れ直す。
//    data の1要素＝1行。列の順は下の TABLES の cols と同じ。

import { kvGet, kvSet } from './gcal.js';

const TABLES = [
  ['items', 'g, n, u, s, v'],
  ['npages', 'id, db, archived, created, edited, props'],
  ['ndbs', 'id, data, ignored'],
  ['gmap', 'tid, eid, h'],
];
const CHUNK = 500;                     // 1回に写す行数（1行の上限 2MB に収まる大きさ）
const KEEP_DAYS = 30;
const DB_LIMIT = 500 * 1024 * 1024;    // 無料枠の 1つの DB の上限
const WARN_RATIO = 0.9;
const START_HOUR_JST = 4;

const jst = now => new Date(now + 9 * 3600 * 1000);
const jstDay = now => jst(now).toISOString().slice(0, 10);

async function dbSize(db) {
  try { const r = await db.prepare('SELECT 1').run(); return (r && r.meta && r.meta.size_after) || 0; } catch (e) { return 0; }
}

// 毎分の Cron から呼ぶ。やることが無ければすぐ戻る（kv を1回読むだけ）
export async function backupTick(env) {
  if (!env.BK) return;
  const now = Date.now(), day = jstDay(now);
  let job = null;
  try { job = JSON.parse((await kvGet(env, 'bk_job')) || 'null'); } catch (e) { job = null; }
  if (job && job.day !== day) job = null;                 // 前の日のやりかけは捨てて、今日の分を作り直す
  if (!job) {
    if (jst(now).getUTCHours() < START_HOUR_JST) return;
    if ((await kvGet(env, 'bk_last')) === day) return;
    await env.BK.prepare('CREATE TABLE IF NOT EXISTS snaps (day TEXT NOT NULL, tbl TEXT NOT NULL, part INTEGER NOT NULL, rows INTEGER, data TEXT, PRIMARY KEY (day, tbl, part))').run();
    await env.BK.prepare('DELETE FROM snaps WHERE day = ?1').bind(day).run();
    job = { day, t: 0, off: 0, part: 0, rows: 0, bytes: 0, at: now };
  }

  if (job.t < TABLES.length) {
    const [tbl, cols] = TABLES[job.t];
    // JSON にするのは D1（SQLite）の中でやる。Worker は出来上がった文字列を受け渡すだけなので CPU をほぼ使わない
    //  2026-12-10：シールの絵（1行10KBほど）も入るので、1つの塊が 1行の上限（2MB）を超えそうなら行数を減らして取り直す
    let lim = CHUNK, r = null;
    for (let tries = 0; tries < 6; tries++) {
      r = await env.DB.prepare(
        `SELECT count(*) AS c, json_group_array(json_array(${cols})) AS j FROM (SELECT ${cols} FROM ${tbl} ORDER BY rowid LIMIT ?1 OFFSET ?2)`
      ).bind(lim, job.off).first();
      if (!r || String(r.j || '').length <= 1800000 || lim <= 1) break;
      lim = Math.max(1, Math.floor(lim / 4));
    }
    const c = (r && r.c) || 0;
    if (c) {
      await env.BK.prepare('INSERT OR REPLACE INTO snaps (day, tbl, part, rows, data) VALUES (?1, ?2, ?3, ?4, ?5)')
        .bind(day, tbl, job.part, c, r.j).run();
      job.rows += c; job.bytes += String(r.j).length; job.off += lim; job.part++;
    }
    if (c < lim) { job.t++; job.off = 0; job.part = 0; }
    await kvSet(env, 'bk_job', JSON.stringify(job));
    return;
  }

  // 全部写せた：古いものを消し、大きさを記録して終わり
  const cut = jstDay(now - KEEP_DAYS * 86400 * 1000);
  await env.BK.prepare('DELETE FROM snaps WHERE day < ?1').bind(cut).run();
  const size = await dbSize(env.DB), bkSize = await dbSize(env.BK);
  const days = await env.BK.prepare('SELECT count(DISTINCT day) AS d FROM snaps').first();
  const st = {
    day, rows: job.rows, bytes: job.bytes, days: (days && days.d) || 0, at: now,
    size, bkSize, limit: DB_LIMIT,
    warn: size > DB_LIMIT * WARN_RATIO || bkSize > DB_LIMIT * WARN_RATIO,
  };
  await kvSet(env, 'bk_status', JSON.stringify(st));
  await kvSet(env, 'bk_last', day);
  await kvSet(env, 'bk_job', null);
}

// アプリ・AI に返す「保存容量とバックアップの状態」（秘密は含まない）
export async function storeStatus(env) {
  try {
    const st = JSON.parse((await kvGet(env, 'bk_status')) || 'null');
    if (!st) return { backup: null };
    return { backup: st.day, days: st.days, size: st.size, bkSize: st.bkSize, limit: st.limit, warn: !!st.warn };
  } catch (e) { return { backup: null }; }
}
