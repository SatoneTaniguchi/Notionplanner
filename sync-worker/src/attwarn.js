// 勤怠の記録が、会社の打刻とずれていそうな日を見つける（2026-12-22）
//
// なぜ：AI（Muse など）が勤怠をDBに直接書くことが多く、アプリの画面の警告だけでは、書いた AI にも本人にも届かないため。
//       書き込み（set_attendance_day）と読み取り（get_attendance）の返事に warnings を付け、AI がユーザーへ伝えられるようにする。
// 規則はアプリ（NotionTODO1.html の warnDays）と同じ。直すときは両方そろえること。
// 祝日の一覧はここに無いので、「所定の日か」は平日かどうかで見る（祝日に出勤した日は、所定と違う警告が出たら無視してよい）。

const hm = s => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s == null ? '' : s).trim()); return m ? (+m[1]) * 60 + (+m[2]) : null; };
const fmt = m => Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0');
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const BASE = 465;                                   // 定時 7:45
const CREDIT = { full: 465, am: 195, pm: 270 };     // 有給の勤務扱い（全休7:45／午前休3:15／午後休4:30）
const BRK = [[720, 780], [1050, 1065], [1305, 1320]]; // 休憩 12:00–13:00・17:30–17:45・21:45–22:00

function worked(a, b) { let m = b - a; BRK.forEach(([s, e]) => { m -= Math.max(0, Math.min(b, e) - Math.max(a, s)); }); return m; }

// date: 'YYYY-MM-DD'、rec: その日の記録、today: 今日の日付（日本時間）。返すのは [{code, message}]
export function attWarnings(date, rec, today) {
  const out = [];
  if (!rec || typeof rec !== 'object' || date > today) return out;
  const ss = Array.isArray(rec.sessions) ? rec.sessions.filter(s => s && (s.in || s.out)) : [];
  if (!ss.length) return out;
  const isToday = date === today;
  const hasManual = rec.manualWork != null && rec.manualWork !== '';
  if (hasManual) return out;                          // 実働を直接入れた日は、会社の数字をそのまま写したものとみなす
  const dow = new Date(date + 'T00:00:00Z').getUTCDay();
  const md = +date.slice(5, 7), dd = +date.slice(8, 10);
  const coOff = (md === 12 && dd >= 30) || (md === 1 && dd <= 3);   // 年末年始は会社の休み
  const sched = !rec.holiday && (rec.workday || (dow !== 0 && dow !== 6 && !coOff));
  const lv = rec.leave || 'none';
  const label = date.slice(5).replace('-', '/') + '（' + WD[dow] + '）';
  const ins = ss.map(s => hm(s.in)).filter(v => v != null);
  const first = ins.length ? Math.min(...ins) : null;
  const last = ss[ss.length - 1];
  const open = ss.some(s => s.in && !s.out);

  if (lv !== 'am' && lv !== 'full' && first != null && first >= 720)
    out.push({ code: 'late_start', message: `${label} 午前休なしで ${fmt(first)} 開始になっています。会社の打刻と合っていますか？` });
  if (!isToday && open)
    out.push({ code: 'no_end', message: `${label} 退勤の記録がありません。会社の打刻で退勤時刻を確認してください。` });
  else if (!isToday && last && last.paused && last.out)
    out.push({ code: 'paused', message: `${label} 中断のままで、再開・退勤の記録がありません。` });
  ss.forEach(s => {
    const a = hm(s.in), b = hm(s.out);
    if (a != null && b != null && b <= a) out.push({ code: 'out_before_in', message: `${label} 退勤 ${fmt(b)} が出勤 ${fmt(a)} より前になっています。` });
  });
  const outs = ss.map(s => hm(s.out)).filter(v => v != null);
  if (outs.length && Math.max(...outs) >= 1320)
    out.push({ code: 'after_22', message: `${label} 22:00 以降の退勤（${fmt(Math.max(...outs))}）です。22時以降は勤務に数えません。会社の打刻を確認してください。` });
  if (!isToday && !open && sched && lv !== 'full') {
    let w = 0;
    ss.forEach(s => { const a = hm(s.in), b = hm(s.out); if (a != null && b != null && b > a) w += worked(a, b); });
    const tgt = BASE - ((lv === 'am' || lv === 'pm') ? CREDIT[lv] : 0);
    if (Math.abs(w - tgt) >= 180)
      out.push({ code: 'deviation', message: `${label} 打刻から数えた実働 ${fmt(Math.max(0, w))} が、所定 ${fmt(tgt)} と3時間以上違います（祝日の出勤なら無視してかまいません）。` });
  }
  return out;
}

export const todayJst = () => new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);

export const WARN_NOTE = '警告（warnings）があるときは、必ずユーザーに伝え、会社の出勤カードの実働・出退勤と照合してもらってください。+40分などの余裕があっても、記録が会社とずれていると不足します（2026-12 に実際に不足した）。';
