/**
 * @OnlyCurrentDoc
 * Notion × Google Calendar 双方向同期スクリプト（改善版）
 *
 * 【GCタイトルのルール】
 * タスク名 [実行期間] #種類
 * 例: 朝のルーティン [毎日] #雑務
 * - [xxx] → (B)実行期間（Select）
 * - #xxx  → (B)種類（Select）
 *
 * 【改善点】
 * 1. GC->Notion作成済みページIDをSetで管理 → Notion->GCフェーズでの重複作成を防止
 * 2. 作成直後のページをセッション内キャッシュに追加 → API反映ラグによる重複を防止
 * 3. GC->Notionフェーズ内でも作成済みMapをリアルタイム更新
 * 4. 重複検知時のログを詳細化（原因を明示）
 * 5. ScriptPropertiesによる「実行中フラグ」で二重起動をより確実にブロック
 * 6. [修正] アーカイブ済みページのGCイベント削除がスキップされるバグを修正
 */

// ============================================================
// --- 設定項目 --- ★★★ 環境に合わせて変更してください ★★★
// ============================================================
// 【記録用に書き換え】元は秘密の値をそのまま書いていた。公開リポジトリなので値は消し、スクリプト プロパティから読む形にしてある。
const NOTION_API_KEY     = PropertiesService.getScriptProperties().getProperty('NOTION_API_KEY');   // Notion のインテグレーションのシークレット（ntn_…）
const NOTION_DATABASE_ID = '83186a1d07eb4ad3b494a6e34f9d0560';
const CALENDAR_ID        = PropertiesService.getScriptProperties().getProperty('CALENDAR_ID');      // 同期先の Google カレンダーの ID（…@group.calendar.google.com。Googleカレンダーの「設定と共有」→「カレンダーの統合」）
const SYNC_RANGE_DAYS    = 60;

// Notionデータベースのプロパティ名
const NOTION_PROPS = {
  name:           'タイトル（動詞）',
  date:           '(A)実行日',
  gcEventId:      '(f)GC Event ID',
  gcLink:         '(f)GC Link',
  periodTag:      '(B)実行期間',
  category:       '(B)種類',
  done:           '(A)done',
  estimatedHours: '(C)見込み/h',
  actualHours:    '(C)手入力実績時間_out',
};

const GC_COLOR_DONE    = '5';
const GC_COLOR_DEFAULT = '0';
const DONE_MARK        = '✅ ';
const DONE_SYNC_HOURS  = 24;

const QUICK_CHECK_MINUTES = 6;
const GC_EXT_PROP_NOTION_PAGE_ID     = 'notionPageId';
const SCRIPT_LOCK                    = LockService.getScriptLock();
const MAX_LOCK_WAIT_SECONDS          = 30;
const MAX_EXECUTION_TIME_SECONDS     = 330;
const NOTION_API_BASE_URL            = 'https://api.notion.com/v1';
const NOTION_API_VERSION             = '2022-06-28';
const TIMESTAMP_COMPARISON_BUFFER_MS = 30000;
const MAX_API_RETRIES                = 3;
const RETRY_WAIT_BASE_MS             = 1000;
const TRIGGER_FUNCTION_NAME          = 'mainSyncTrigger';

const RUNNING_FLAG_KEY     = 'SYNC_RUNNING';
const RUNNING_FLAG_TIMEOUT = 6 * 60 * 1000;

// ============================================================
// --- セッション内キャッシュ（実行ごとにリセット）---
// ============================================================
let newlyCreatedNotionPageIds = new Set();
let gcEventIdToNotionPageIdCache = new Map();

// ============================================================
// --- メイン処理 ---
// ============================================================

function mainSyncTrigger() {
  const scriptStartTime = new Date().getTime();
  Logger.log(`同期処理を開始します... 開始時刻: ${new Date(scriptStartTime).toLocaleString()}`);

  const scriptProps  = PropertiesService.getScriptProperties();
  const runningFlag  = scriptProps.getProperty(RUNNING_FLAG_KEY);
  if (runningFlag) {
    const flagTime = parseInt(runningFlag, 10);
    if (!isNaN(flagTime) && (Date.now() - flagTime) < RUNNING_FLAG_TIMEOUT) {
      Logger.log(`[実行中フラグ] 別プロセスが実行中のため今回はスキップします。フラグ設定時刻: ${new Date(flagTime).toLocaleString()}`);
      return;
    } else {
      Logger.log(`[実行中フラグ] タイムアウト済みのフラグを検出。前回の実行が異常終了した可能性があります。フラグをリセットして続行します。`);
    }
  }

  if (!SCRIPT_LOCK.tryLock(MAX_LOCK_WAIT_SECONDS * 1000)) {
    Logger.log('他のプロセスが実行中のため、今回の同期処理をスキップします。');
    return;
  }

  newlyCreatedNotionPageIds    = new Set();
  gcEventIdToNotionPageIdCache = new Map();

  scriptProps.setProperty(RUNNING_FLAG_KEY, String(Date.now()));

  let errorOccurred = false;
  try {
    if (typeof Calendar === 'undefined') {
      throw new Error("Google Calendar API 詳細サービスが無効です。「サービス」+から追加してください。");
    }
    if (!NOTION_API_KEY || NOTION_API_KEY === 'YOUR_NOTION_API_KEY') {
      throw new Error("Notion APIキーが設定されていません。");
    }
    if (!NOTION_DATABASE_ID || NOTION_DATABASE_ID === 'YOUR_NOTION_DATABASE_ID') {
      throw new Error("NotionデータベースIDが設定されていません。");
    }

    Logger.log("--- 軽量チェック開始 ---");
    if (!hasRecentChanges()) {
      Logger.log("直近の変更なし。フル同期をスキップします。");
      return;
    }
    Logger.log("変更を検出。フル同期を実行します。");

    const today = new Date(); today.setHours(0, 0, 0, 0);
    const syncStartDate = new Date(today);
    const syncEndDate   = new Date(today);
    syncEndDate.setDate(syncEndDate.getDate() + SYNC_RANGE_DAYS);

    Logger.log("--- Notionページ一括取得開始 ---");
    const sharedNotionPages = getAllNotionPagesInDateRange(syncStartDate, syncEndDate, scriptStartTime);
    if (sharedNotionPages === null) {
      Logger.log("Notionページの取得に失敗したため、同期処理全体を中断します。");
      return;
    }
    Logger.log(`Notionページ一括取得完了: ${sharedNotionPages.length} 件`);

    if (isTimeRunningOut(scriptStartTime)) return;

    Logger.log("--- Google Calendar -> Notion 同期開始 ---");
    syncGoogleCalendarToNotion(scriptStartTime, sharedNotionPages);
    Logger.log("--- Google Calendar -> Notion 同期終了 ---");

    if (isTimeRunningOut(scriptStartTime)) return;

    Logger.log("--- Notion -> Google Calendar 同期開始 ---");
    syncNotionToGoogleCalendar(scriptStartTime, sharedNotionPages);
    Logger.log("--- Notion -> Google Calendar 同期終了 ---");

    if (!isTimeRunningOut(scriptStartTime)) {
      const elapsedTime = (new Date().getTime() - scriptStartTime) / 1000;
      Logger.log(`同期処理が正常に完了しました。経過時間: ${elapsedTime.toFixed(1)}秒`);
    }

  } catch (error) {
    errorOccurred = true;
    Logger.log(`同期処理中にエラーが発生しました: ${error}\n${error.stack || ''}`);
  } finally {
    scriptProps.deleteProperty(RUNNING_FLAG_KEY);
    SCRIPT_LOCK.releaseLock();
    if (errorOccurred) {
      Logger.log("同期処理はエラーにより終了しました。");
    } else if (isTimeRunningOut(scriptStartTime)) {
      Logger.log(`同期処理は実行時間制限(${MAX_EXECUTION_TIME_SECONDS}秒)により中断されました。`);
    }
  }
}

function isTimeRunningOut(startTime) {
  const elapsed = (new Date().getTime() - startTime) / 1000;
  if (elapsed >= MAX_EXECUTION_TIME_SECONDS) {
    Logger.log(`GAS実行時間制限超過のため中断。経過時間: ${elapsed.toFixed(1)}秒`);
    return true;
  }
  return false;
}

// ============================================================
// --- 軽量チェック（変更検出） ---
// ============================================================

function hasRecentChanges() {
  const thresholdMs  = QUICK_CHECK_MINUTES * 60 * 1000;
  const updatedMin   = new Date(Date.now() - thresholdMs).toISOString();

  try {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const syncEndDate = new Date(today);
    syncEndDate.setDate(syncEndDate.getDate() + SYNC_RANGE_DAYS);

    const result = Calendar.Events.list(CALENDAR_ID, {
      updatedMin,
      maxResults:   1,
      singleEvents: true,
      showDeleted:  true,
      timeMin:      today.toISOString(),
      timeMax:      syncEndDate.toISOString(),
      fields:       "items(id,updated)"
    });
    if (result.items && result.items.length > 0) {
      Logger.log(`[軽量チェック] GC側に直近の変更あり (ID: ${result.items[0].id})`);
      return true;
    }
  } catch (e) {
    Logger.log(`[軽量チェック] GCチェックエラー（フル同期を実行）: ${e}`);
    return true;
  }

  try {
    const payload = {
      filter: {
        timestamp:        "last_edited_time",
        last_edited_time: { on_or_after: new Date(Date.now() - thresholdMs).toISOString() }
      },
      sorts: [{ timestamp: "last_edited_time", direction: "descending" }],
      page_size: 1
    };
    const response = callNotionApi(`/databases/${NOTION_DATABASE_ID}/query`, 'post', payload);
    if (response.results && response.results.length > 0) {
      Logger.log(`[軽量チェック] Notion側に直近の変更あり (ID: ${response.results[0].id})`);
      return true;
    }
  } catch (e) {
    Logger.log(`[軽量チェック] Notionチェックエラー（フル同期を実行）: ${e}`);
    return true;
  }

  return false;
}

// ============================================================
// --- Google Calendar -> Notion 同期 ---
// ============================================================

function syncGoogleCalendarToNotion(scriptStartTime, sharedNotionPages) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const syncStartDate = new Date(today);
  const syncEndDate   = new Date(today);
  syncEndDate.setDate(syncEndDate.getDate() + SYNC_RANGE_DAYS);

  const notionPages  = sharedNotionPages;
  const notionByGcId = new Map();
  for (const page of notionPages) {
    const gcId = page.properties?.[NOTION_PROPS.gcEventId]?.rich_text?.[0]?.plain_text;
    if (gcId) {
      notionByGcId.set(gcId, page);
      gcEventIdToNotionPageIdCache.set(gcId, page.id);
    }
  }

  const events = getAllGcEventsInRange(syncStartDate, syncEndDate, scriptStartTime);
  if (events === null) { Logger.log("GCイベントの取得に失敗したため、GC->Notion同期を中断します。"); return; }
  if (events.length === 0) return;

  Logger.log(`GC: 同期対象期間内のイベント ${events.length} 件を処理します。`);
  let processedCount = 0, createdCount = 0, updatedCount = 0, deletedCount = 0, skippedCount = 0, errorCount = 0;

  const donesSyncThreshold = new Date(Date.now() - DONE_SYNC_HOURS * 60 * 60 * 1000);

  for (const event of events) {
    if (isTimeRunningOut(scriptStartTime)) return;

    const eventId               = event.id;
    const status                = event.status;
    const gcUpdatedTime         = event.updated ? new Date(event.updated) : null;
    const notionPageIdFromEvent = event.extendedProperties?.private?.[GC_EXT_PROP_NOTION_PAGE_ID];

    try {
      if (!event.summary || event.summary.trim() === '') {
        Logger.log(`[スキップ] GCイベント(${eventId})のタイトルが空です。`);
        skippedCount++;
        const pageToArchive = notionPageIdFromEvent
          ? getNotionPageById(notionPageIdFromEvent)
          : findNotionPageByGcEventId(eventId);
        if (pageToArchive && !pageToArchive.archived) deleteNotionPage(pageToArchive.id);
        continue;
      }

      if (status === 'cancelled') {
        let pageFoundAndDeleted = false;
        if (notionPageIdFromEvent) {
          const pageById = getNotionPageById(notionPageIdFromEvent);
          if (pageById && !pageById.archived) {
            if (deleteNotionPage(notionPageIdFromEvent)) { deletedCount++; processedCount++; pageFoundAndDeleted = true; }
            else { errorCount++; }
          } else if (pageById && pageById.archived) { skippedCount++; pageFoundAndDeleted = true; }
        }
        if (!pageFoundAndDeleted) {
          const notionPage = findNotionPageByGcEventId(eventId);
          if (notionPage && !notionPage.archived) {
            if (deleteNotionPage(notionPage.id)) { deletedCount++; processedCount++; pageFoundAndDeleted = true; }
            else { errorCount++; }
          } else if (notionPage && notionPage.archived) { skippedCount++; pageFoundAndDeleted = true; }
        }
        if (!pageFoundAndDeleted) skippedCount++;
        continue;
      }

      const cachedNotionPageId = gcEventIdToNotionPageIdCache.get(eventId);
      let targetNotionPage = null;

      if (cachedNotionPageId) {
        targetNotionPage = notionByGcId.get(eventId) || getNotionPageById(cachedNotionPageId);
      } else {
        if (notionPageIdFromEvent) targetNotionPage = getNotionPageById(notionPageIdFromEvent);
        if (!targetNotionPage) targetNotionPage = notionByGcId.get(eventId) || null;
      }

      if (targetNotionPage) {
        if (targetNotionPage.archived) { skippedCount++; continue; }

        const notionLastEditedForDone = new Date(targetNotionPage.last_edited_time);
        const notionIsNewer = gcUpdatedTime &&
          notionLastEditedForDone.getTime() > gcUpdatedTime.getTime() + TIMESTAMP_COMPARISON_BUFFER_MS;

        if (gcUpdatedTime && gcUpdatedTime > donesSyncThreshold && !notionIsNewer) {
          updateNotionDoneAndHours(targetNotionPage.id, event);
        } else if (notionIsNewer) {
          Logger.log(`[done同期スキップ] Notion(${targetNotionPage.id})の方が新しいためGCからのdone上書きをスキップ`);
        }

        const notionLastEditedTime = new Date(targetNotionPage.last_edited_time);
        if (gcUpdatedTime && notionLastEditedTime.getTime() > gcUpdatedTime.getTime() + TIMESTAMP_COMPARISON_BUFFER_MS) {
          skippedCount++;
          if (!notionPageIdFromEvent) addNotionPageIdToGcEvent(eventId, targetNotionPage.id);
        } else {
          if (updateNotionPageFromGcEvent(targetNotionPage.id, event)) {
            updatedCount++; processedCount++;
            if (!notionPageIdFromEvent) addNotionPageIdToGcEvent(eventId, targetNotionPage.id);
          } else { errorCount++; }
        }
      } else {
        const startDate = event.start?.dateTime ? event.start.dateTime.slice(0, 10) : event.start?.date;
        const { title: pureTitleFromGc } = extractTagsFromGcTitle(event.summary ?? '');

        const pageByGcId = findNotionPageByGcEventId(eventId);
        if (pageByGcId && !pageByGcId.archived) {
          Logger.log(`[重複防止・GC ID一致] GCイベント(${eventId})に対応するNotionページ(${pageByGcId.id})を発見。更新します。`);
          if (updateNotionPageFromGcEvent(pageByGcId.id, event)) {
            updatedCount++; processedCount++;
            addNotionPageIdToGcEvent(eventId, pageByGcId.id);
            gcEventIdToNotionPageIdCache.set(eventId, pageByGcId.id);
          } else { errorCount++; }
          continue;
        }

        const duplicatePage = findNotionPageByTitleAndDate(pureTitleFromGc, startDate);
        if (duplicatePage) {
          Logger.log(`⛔ 重複防止[タイトル+日付一致]：「${pureTitleFromGc}」は既にNotionに存在するためスキップ (Notion ID: ${duplicatePage.id})`);
          skippedCount++;
          const hasGcEventId = duplicatePage.properties?.[NOTION_PROPS.gcEventId]?.rich_text?.[0]?.plain_text;
          if (!hasGcEventId) {
            updateNotionWithGcEventId(duplicatePage.id, eventId);
            addNotionPageIdToGcEvent(eventId, duplicatePage.id);
            gcEventIdToNotionPageIdCache.set(eventId, duplicatePage.id);
          }
          newlyCreatedNotionPageIds.add(duplicatePage.id);
          continue;
        }

        const newPage = createNotionPageFromGcEvent(event);
        if (newPage?.id) {
          createdCount++; processedCount++;
          addNotionPageIdToGcEvent(eventId, newPage.id);
          newlyCreatedNotionPageIds.add(newPage.id);
          gcEventIdToNotionPageIdCache.set(eventId, newPage.id);
          notionByGcId.set(eventId, newPage);
          Logger.log(`✅ Notionページ新規作成: 「${pureTitleFromGc}」(GC:${eventId} -> Notion:${newPage.id})`);
        } else {
          Logger.log(`[エラー] Notionページの新規作成失敗 (GC ID: ${eventId})`); errorCount++;
        }
      }
    } catch (e) { errorCount++; Logger.log(`[エラー] GC Event(${eventId})処理中: ${e}\n${e.stack || ''}`); }
  } // ← for (const event of events) ループの閉じ括弧

  // ★追加: アーカイブ済みNotionページに対応するGCイベントを掃除（query非依存）
  deleteGcEventsForArchivedNotionPages(events, sharedNotionPages, scriptStartTime);

  Logger.log(`GC -> Notion 結果: 処理=${processedCount}, ...`);  // ← 既存のログ行

  Logger.log(`GC -> Notion 結果: 処理=${processedCount}, 新規=${createdCount}, 更新=${updatedCount}, 削除=${deletedCount}, スキップ=${skippedCount}, エラー=${errorCount}`);
  Logger.log(`このフェーズで作成・確認したNotionページ数: ${newlyCreatedNotionPageIds.size} 件（次フェーズでスキップ対象）`);
}

function getAllGcEventsInRange(startDate, endDate, scriptStartTime) {
  const allEvents = []; let nextPageToken = null;
  const syncOptions = {
    maxResults: 250, singleEvents: true, orderBy: 'startTime', showDeleted: true,
    timeMin: startDate.toISOString(), timeMax: endDate.toISOString(),
    fields: "items(id,status,summary,start,end,updated,htmlLink,colorId,description,extendedProperties/private),nextPageToken"
  };
  let attempt = 0;
  do {
    if (isTimeRunningOut(scriptStartTime)) return null;
    if (nextPageToken) syncOptions.pageToken = nextPageToken;
    try {
      const eventList = Calendar.Events.list(CALENDAR_ID, syncOptions);
      if (eventList.items) allEvents.push(...eventList.items);
      nextPageToken = eventList.nextPageToken; attempt = 0;
    } catch (e) {
      Logger.log(`GCイベント取得エラー: ${e}`);
      if (e.details && e.details.code === 403 && e.details.message.includes('Rate Limit Exceeded')) {
        attempt++;
        if (attempt <= MAX_API_RETRIES) {
          const waitTime = RETRY_WAIT_BASE_MS * Math.pow(2, attempt - 1);
          Logger.log(`-> Rate Limit超過。${waitTime / 1000}秒待機してリトライ (${attempt}/${MAX_API_RETRIES})`);
          Utilities.sleep(waitTime); continue;
        } else { Logger.log(`-> リトライ上限超過。取得中止。`); return null; }
      } else if (e.details) { Logger.log(`-> 詳細: ${JSON.stringify(e.details)}`); }
      Logger.log("-> GCイベント取得中に回復不能エラー発生。"); return null;
    }
  } while (nextPageToken);
  return allEvents;
}

// ============================================================
// --- Notion -> Google Calendar 同期 ---
// ============================================================

function syncNotionToGoogleCalendar(scriptStartTime, sharedNotionPages) {
  const pages = sharedNotionPages;
  if (pages === null) { Logger.log("Notionページの取得失敗。Notion->GC同期中断。"); return; }
  if (pages.length === 0) return;

  Logger.log(`Notion: 同期対象期間内のページ ${pages.length} 件を処理。`);
  let processedCount = 0, createdCount = 0, updatedCount = 0, deletedCount = 0, skippedCount = 0, errorCount = 0;

  for (const page of pages) {
    if (isTimeRunningOut(scriptStartTime)) return;

    const pageId               = page.id;
    const isArchived           = page.archived;
    const notionLastEditedTime = new Date(page.last_edited_time);
    const gcEventId            = page.properties[NOTION_PROPS.gcEventId]?.rich_text?.[0]?.plain_text?.trim();

    try {
      // アーカイブ済みページは必ずここで処理してcontinue（newlyCreatedチェックより先）
      if (isArchived) {
        if (gcEventId) {
          if (deleteGcEvent(gcEventId)) { deletedCount++; processedCount++; }
          else { skippedCount++; }
        } else { skippedCount++; }
        continue;
      }

      // ★修正: isArchivedでないページだけスキップ対象にする
      // 修正前はアーカイブ済みページもここでスキップされてGCイベントが削除されないバグがあった
      if (newlyCreatedNotionPageIds.has(pageId)) {
        Logger.log(`[スキップ・重複防止] Notion Page(${pageId})は今回のGC->Notionフェーズで作成済みのためスキップします。`);
        skippedCount++;
        continue;
      }

      const notionTitle = page.properties[NOTION_PROPS.name]?.title?.[0]?.plain_text?.trim() || "";
      if (notionTitle === "") {
        Logger.log(`[スキップ] Notionページ(${pageId})タイトル空。`);
        skippedCount++;
        if (gcEventId) deleteGcEvent(gcEventId);
        continue;
      }
      if (!page.properties[NOTION_PROPS.date]?.date?.start) {
        Logger.log(`[スキップ] Notionページ(${pageId})日付未設定。GCイベントはそのまま残します。`);
        skippedCount++;
        continue;
      }

      let existingGcEvent = null;
      if (gcEventId) existingGcEvent = getGcEventById(gcEventId);

      if (!existingGcEvent && !gcEventId) {
        const cachedGcEventId = [...gcEventIdToNotionPageIdCache.entries()]
          .find(([gcId, nId]) => nId === pageId)?.[0];
        if (cachedGcEventId) {
          Logger.log(`[キャッシュヒット] Notion(${pageId})のGCイベントID(${cachedGcEventId})をキャッシュから発見。GC Event IDを書き込みます。`);
          updateNotionWithGcEventId(pageId, cachedGcEventId);
          skippedCount++;
          continue;
        }
      }

      if (existingGcEvent) {
        const gcUpdatedTime = existingGcEvent.updated ? new Date(existingGcEvent.updated) : null;

        if (existingGcEvent.status === 'cancelled') {
          Logger.log(`-> GC(${gcEventId})がキャンセル済みのためNotionページ(${pageId})もアーカイブします。`);
          if (deleteNotionPage(pageId)) { deletedCount++; processedCount++; }
          else { errorCount++; }
          continue;
        }

        if (gcUpdatedTime && gcUpdatedTime.getTime() > notionLastEditedTime.getTime() + TIMESTAMP_COMPARISON_BUFFER_MS) {
          skippedCount++;
        } else {
          if (updateGcEventFromNotionPage(gcEventId, page, existingGcEvent)) { updatedCount++; processedCount++; }
          else { errorCount++; }
        }
      }

      if (!existingGcEvent) {
        const duplicateGcEvent = findGcEventByTitleAndDate(notionTitle, page.properties[NOTION_PROPS.date].date.start);
        if (duplicateGcEvent) {
          Logger.log(`[重複防止・GC側一致] Notion(${pageId})「${notionTitle}」は既にGCに存在するため紐付けのみ: GC(${duplicateGcEvent.id})`);
          updateNotionWithGcEventId(pageId, duplicateGcEvent.id);
          addNotionPageIdToGcEvent(duplicateGcEvent.id, pageId);
          gcEventIdToNotionPageIdCache.set(duplicateGcEvent.id, pageId);
          skippedCount++;
        } else {
          const newEvent = createGcEventFromNotionPage(page);
          if (newEvent?.id) {
            createdCount++; processedCount++;
            updateNotionWithGcEventId(pageId, newEvent.id);
            addNotionPageIdToGcEvent(newEvent.id, pageId);
            gcEventIdToNotionPageIdCache.set(newEvent.id, pageId);
            Logger.log(`✅ GCイベント新規作成: 「${notionTitle}」(Notion:${pageId} -> GC:${newEvent.id})`);
          } else {
            Logger.log(`[エラー] GCイベント新規作成失敗 (Notion ID: ${pageId})`); errorCount++;
          }
        }
      }
    } catch (e) { errorCount++; Logger.log(`[エラー] Notion Page(${pageId})処理中: ${e}\n${e.stack || ''}`); }
  }
  Logger.log(`Notion -> GC 結果: 処理=${processedCount}, 新規=${createdCount}, 更新=${updatedCount}, 削除=${deletedCount}, スキップ=${skippedCount}, エラー=${errorCount}`);
}

function getAllNotionPagesInDateRange(startDate, endDate, scriptStartTime) {
  const allPages = []; let nextCursor = null;
  const startDateStr = startDate.toISOString().split('T')[0];
  const endDateStr   = endDate.toISOString().split('T')[0];
  const filter = { and: [
    { property: NOTION_PROPS.date, date: { on_or_after:  startDateStr } },
    { property: NOTION_PROPS.date, date: { on_or_before: endDateStr   } }
  ]};
  let attempt = 0;
  do {
    if (isTimeRunningOut(scriptStartTime)) return null;
    const payload = { filter, page_size: 100 };
    if (nextCursor) payload.start_cursor = nextCursor;
    try {
      const response = callNotionApi(`/databases/${NOTION_DATABASE_ID}/query`, 'post', payload);
      if (response.results) allPages.push(...response.results);
      nextCursor = response.next_cursor; attempt = 0;
      if (!response.has_more) break;
    } catch (e) {
      Logger.log(`Notionページ取得エラー: ${e}`);
      if (e.message.includes('Rate limit exceeded') || e.message.includes('status 429')) {
        attempt++;
        if (attempt <= MAX_API_RETRIES) {
          const waitTime = RETRY_WAIT_BASE_MS * Math.pow(2, attempt - 1);
          Logger.log(`-> Rate Limit超過。${waitTime / 1000}秒待機してリトライ (${attempt}/${MAX_API_RETRIES})`);
          Utilities.sleep(waitTime); continue;
        } else { Logger.log(`-> リトライ上限超過。取得中止。`); return null; }
      }
      Logger.log("-> Notionページ取得中に回復不能エラー発生。"); return null;
    }
  } while (nextCursor);
  return allPages;
}

// ============================================================
// --- Google Calendar API Helper ---
// ============================================================

function getGcEventById(eventId) {
  try {
    return Calendar.Events.get(CALENDAR_ID, eventId, {
      fields: "id,status,updated,summary,start,end,colorId,description,extendedProperties/private"
    });
  } catch (e) {
    if (e.message.includes('Not Found')) return null;
    else if (e instanceof ReferenceError) throw e;
    else { Logger.log(`[getGcEventById] GC取得エラー(ID:${eventId}):${e}`); return null; }
  }
}

function createGcEventFromNotionPage(page) {
  const pageId = page.id;
  try {
    const res = buildGcEventResourceFromNotionPage(page);
    return Calendar.Events.insert(res, CALENDAR_ID);
  } catch (e) {
    Logger.log(`[createGcEvent] GC作成失敗(Notion:${pageId}):${e}${e.details ? JSON.stringify(e.details) : ''}`);
    if (e instanceof ReferenceError) throw e;
    return null;
  }
}

function updateGcEventFromNotionPage(eventId, page, existingGcEvent) {
  const pageId = page.id;
  try {
    const res = buildGcEventResourceFromNotionPage(page);
    if (existingGcEvent?.start?.dateTime && res.start?.date) {
      const tz      = existingGcEvent.start.timeZone || Session.getScriptTimeZone();
      const dateStr = res.start.date;
      res.start = { dateTime: `${dateStr}T00:00:00`, timeZone: tz };
      res.end   = { dateTime: `${dateStr}T01:00:00`, timeZone: tz };
      Logger.log(`[updateGcEvent] dateTime形式に変換して更新(ID:${eventId})`);
    }
    const patch = {
      summary:            res.summary,
      start:              res.start,
      end:                res.end,
      colorId:            res.colorId,
      extendedProperties: res.extendedProperties
    };
    return Calendar.Events.patch(patch, CALENDAR_ID, eventId);
  } catch (e) {
    Logger.log(`[updateGcEvent] GC更新失敗(ID:${eventId},Notion:${pageId}):${e}${e.details ? JSON.stringify(e.details) : ''}`);
    if (e.message.includes('Not Found')) return null;
    else if (e instanceof ReferenceError) throw e;
    return null;
  }
}

function deleteGcEvent(eventId) {
  if (!eventId) return false;
  try {
    Calendar.Events.remove(CALENDAR_ID, eventId);
    return true;
  } catch (e) {
    if (e.message.includes('Not Found')) return false;
    else if (e instanceof ReferenceError) { Logger.log("[deleteGcEvent] GC API無効"); throw e; }
    else { Logger.log(`[deleteGcEvent] GC削除エラー(ID:${eventId}):${e}`); return false; }
  }
}

function addNotionPageIdToGcEvent(eventId, pageId) {
  if (!eventId || !pageId) return false;
  try {
    const event = getGcEventById(eventId);
    if (!event) { Logger.log(`[addNotionPageIdToGcEvent] GC(${eventId})見つからず追記不可`); return false; }
    const props = event.extendedProperties?.private || {};
    if (props[GC_EXT_PROP_NOTION_PAGE_ID] === pageId) return true;
    const resource = { extendedProperties: { private: { ...props, [GC_EXT_PROP_NOTION_PAGE_ID]: pageId } } };
    Calendar.Events.patch(resource, CALENDAR_ID, eventId);
    return true;
  } catch (e) {
    Logger.log(`[addNotionPageIdToGcEvent] GC(${eventId})へのID(${pageId})追記エラー:${e}`);
    if (e instanceof ReferenceError) throw e;
    return false;
  }
}

// ============================================================
// --- Notion API Helper ---
// ============================================================

function callNotionApi(endpoint, method = 'get', payload = null, muteHttpExceptions = true) {
  const options = {
    method, contentType: 'application/json',
    headers: { 'Authorization': `Bearer ${NOTION_API_KEY}`, 'Notion-Version': NOTION_API_VERSION },
    muteHttpExceptions
  };
  if (payload && (method === 'post' || method === 'patch')) options.payload = JSON.stringify(payload);
  let attempt = 0;
  while (attempt <= MAX_API_RETRIES) {
    try {
      const response     = UrlFetchApp.fetch(NOTION_API_BASE_URL + endpoint, options);
      const responseCode = response.getResponseCode();
      const responseBody = response.getContentText();
      if (responseCode >= 200 && responseCode < 300) {
        try { return JSON.parse(responseBody); }
        catch (parseError) { throw new Error(`Notion API応答JSONパースエラー:${parseError.message}`); }
      } else if (responseCode === 429) {
        attempt++;
        if (attempt <= MAX_API_RETRIES) {
          const wait = RETRY_WAIT_BASE_MS * Math.pow(2, attempt - 1);
          Logger.log(`[callNotionApi] Rate limit(429)。${wait / 1000}秒待機リトライ(${attempt}/${MAX_API_RETRIES})`);
          Utilities.sleep(wait); continue;
        } else { throw new Error(`Notion API Rate limit exceeded after ${MAX_API_RETRIES} retries.`); }
      } else {
        let msg = `Notion APIエラー:Status ${responseCode}`;
        try { const err = JSON.parse(responseBody); msg += ` - ${err.code}:${err.message}`; }
        catch (e) { msg += `\nBody:${responseBody.substring(0, 500)}`; }
        throw new Error(msg);
      }
    } catch (fetchError) { throw new Error(`UrlFetchAppエラー:${fetchError.message}`); }
  }
  throw new Error(`Notion API call failed after ${MAX_API_RETRIES} retries.`);
}

function getNotionPageById(pageId) {
  if (!pageId) return null;
  try { return callNotionApi(`/pages/${pageId}`, 'get'); }
  catch (e) {
    if (e.message.includes('status 404')) return null;
    Logger.log(`[getNotionPageById] ページ取得エラー(ID:${pageId}):${e}`); return null;
  }
}

function findNotionPageByGcEventId(gcEventId, onlyActive = false) {
  if (!gcEventId) return null;
  const payload = { filter: { property: NOTION_PROPS.gcEventId, rich_text: { equals: gcEventId } }, page_size: 1 };
  try {
    const response = callNotionApi(`/databases/${NOTION_DATABASE_ID}/query`, 'post', payload);
    if (response.results?.length > 0) {
      const page = response.results[0];
      if (onlyActive && page.archived) return null;
      return page;
    }
    return null;
  } catch (e) { Logger.log(`[findNotionPageByGcEventId] DB検索エラー(GC ID:${gcEventId}):${e}`); return null; }
}

function createNotionPageFromGcEvent(event) {
  const eventId = event.id;
  try {
    const props   = buildNotionPropertiesFromGcEvent(event);
    const payload = { parent: { database_id: NOTION_DATABASE_ID }, properties: props };
    return callNotionApi('/pages', 'post', payload);
  } catch (e) { Logger.log(`[createNotionPage] Notion作成失敗(GC:${eventId}):${e}`); return null; }
}

function updateNotionPageFromGcEvent(pageId, event) {
  const eventId = event.id;
  try {
    const props = buildNotionPropertiesFromGcEvent(event);
    delete props[NOTION_PROPS.done];
    delete props[NOTION_PROPS.estimatedHours];
    delete props[NOTION_PROPS.category];
    delete props[NOTION_PROPS.periodTag];
    if (!props || Object.keys(props).length === 0) return true;
    callNotionApi(`/pages/${pageId}`, 'patch', { properties: props });
    return true;
  } catch (e) { Logger.log(`[updateNotionPage] Notion更新失敗(ID:${pageId},GC:${eventId}):${e}`); return false; }
}

function deleteNotionPage(pageId) {
  if (!pageId) return false;
  try { callNotionApi(`/pages/${pageId}`, 'patch', { archived: true }); return true; }
  catch (e) { Logger.log(`[deleteNotionPage] Notionアーカイブ失敗(ID:${pageId}):${e}`); return false; }
}

function updateNotionWithGcEventId(pageId, eventId) {
  if (!pageId || !eventId) return false;
  try {
    callNotionApi(`/pages/${pageId}`, 'patch', {
      properties: { [NOTION_PROPS.gcEventId]: { rich_text: [{ type: "text", text: { content: eventId } }] } }
    });
    return true;
  } catch (e) { Logger.log(`[updateNotionWithGcEventId] 書込失敗(Page:${pageId}):${e}`); return false; }
}

function clearGcEventIdFromNotion(pageId) {
  if (!pageId) return false;
  try {
    callNotionApi(`/pages/${pageId}`, 'patch', {
      properties: { [NOTION_PROPS.gcEventId]: { rich_text: [] } }
    });
    return true;
  } catch (e) { Logger.log(`[clearGcEventIdFromNotion] Notion(${pageId})のGC IDクリア失敗:${e}`); return false; }
}

function extractActualMinutesFromDescription(description) {
  if (!description) return null;
  const match = description.match(/\*(\d+)/);
  if (match) {
    const minutes = parseInt(match[1], 10);
    if (!isNaN(minutes) && minutes > 0) return minutes;
  }
  return null;
}

function updateNotionDoneAndHours(pageId, gcEvent) {
  if (!pageId || !gcEvent) return;
  try {
    const props     = {};
    const gcColorId = gcEvent.colorId || '0';
    const isDone    = gcColorId === GC_COLOR_DONE;
    props[NOTION_PROPS.done] = { checkbox: isDone };

    if (gcEvent.start?.dateTime && gcEvent.end?.dateTime) {
      const startMs   = new Date(gcEvent.start.dateTime).getTime();
      const endMs     = new Date(gcEvent.end.dateTime).getTime();
      const diffMin   = Math.round((endMs - startMs) / (1000 * 60));
      const diffHours = Math.round((diffMin / 60) * 100) / 100;
      props[NOTION_PROPS.estimatedHours] = { number: diffHours };
      Logger.log(`[updateNotionDoneAndHours] 見込み時間: ${diffMin}分 = ${diffHours}時間`);
    }

    if (isDone) {
      const actualMin = extractActualMinutesFromDescription(gcEvent.description);
      if (actualMin !== null) {
        props[NOTION_PROPS.actualHours] = { number: actualMin };
        Logger.log(`[updateNotionDoneAndHours] 実績時間書込: ${actualMin}分（メモ欄から取得）`);
      } else {
        Logger.log(`[updateNotionDoneAndHours] メモ欄に実績時間なし。Notion側の実績値を保持。`);
      }
    } else {
      Logger.log(`[updateNotionDoneAndHours] 未完了。Notion側の実績値を保持。`);
    }

    callNotionApi(`/pages/${pageId}`, 'patch', { properties: props });
  } catch (e) {
    Logger.log(`[updateNotionDoneAndHours] 更新失敗(${pageId}):${e}`);
  }
}

// ============================================================
// --- Data Conversion Helpers ---
// ============================================================

function extractTagsFromGcTitle(rawTitle) {
  let title = (rawTitle || '').trim();

  if (title.startsWith(DONE_MARK)) {
    title = title.substring(DONE_MARK.length).trim();
  }

  let categoryTag = null;
  const hashMatch = title.match(/ #(\S+)/);
  if (hashMatch) {
    categoryTag = hashMatch[1].trim();
    title = title.replace(/ #\S+/, '').trim();
  }

  let periodTag = null;
  const bracketMatch = title.match(/ \[(.+?)\]/);
  if (bracketMatch) {
    periodTag = bracketMatch[1].trim();
    title = title.replace(/ \[.+?\]/, '').trim();
  }

  return { title, periodTag, categoryTag };
}

function buildNotionPropertiesFromGcEvent(event) {
  const props   = {};
  const eventId = event.id;

  const { title: titleForNotion, periodTag, categoryTag } = extractTagsFromGcTitle(event.summary?.trim() || '');

  if (!titleForNotion) Logger.log(`[buildNotionProps] 警告:GC(${eventId})タイトル空`);
  props[NOTION_PROPS.name] = { title: [{ text: { content: titleForNotion } }] };

  if (periodTag) {
    props[NOTION_PROPS.periodTag] = { select: { name: periodTag } };
  }
  if (categoryTag) {
    props[NOTION_PROPS.category] = { select: { name: categoryTag } };
  }

  const { startDate, endDate, isAllDay } = parseGcDates(event.start, event.end);
  if (!startDate) throw new Error(`Invalid start date for GC(${eventId})`);
  const startStr = getNotionDateTimeString(startDate, isAllDay);
  const dateProp = { start: startStr };
  if (endDate && !isAllDay) {
    const endStr = getNotionDateTimeString(endDate, false);
    if (endStr) dateProp.end = endStr;
  } else if (endDate && isAllDay) {
    dateProp.end = null;
  }
  props[NOTION_PROPS.date]      = { date: dateProp };
  props[NOTION_PROPS.gcEventId] = { rich_text: [{ type: "text", text: { content: eventId } }] };
  if (NOTION_PROPS.gcLink && event.htmlLink) {
    props[NOTION_PROPS.gcLink] = { url: event.htmlLink };
  } else if (NOTION_PROPS.gcLink) {
    props[NOTION_PROPS.gcLink] = { url: null };
  }

  const gcColorId = event.colorId || '0';
  props[NOTION_PROPS.done] = { checkbox: gcColorId === GC_COLOR_DONE };

  if (!isAllDay && event.start?.dateTime && event.end?.dateTime) {
    const startMs   = new Date(event.start.dateTime).getTime();
    const endMs     = new Date(event.end.dateTime).getTime();
    const diffMin   = Math.round((endMs - startMs) / (1000 * 60));
    const diffHours = Math.round((diffMin / 60) * 100) / 100;
    props[NOTION_PROPS.estimatedHours] = { number: diffHours };
  }

  return props;
}

function buildGcEventResourceFromNotionPage(page) {
  const pageId = page.id;
  const props  = page.properties;

  const isDone  = props[NOTION_PROPS.done]?.checkbox === true;
  let baseTitle = props[NOTION_PROPS.name]?.title?.[0]?.plain_text?.trim() || '';

  const periodTag = props[NOTION_PROPS.periodTag]?.select?.name;
  if (periodTag) baseTitle = `${baseTitle} [${periodTag}]`;

  const categoryTag = props[NOTION_PROPS.category]?.select?.name;
  if (categoryTag) baseTitle = `${baseTitle} #${categoryTag}`;

  const summary = isDone ? `${DONE_MARK}${baseTitle}` : baseTitle;
  if (!summary) throw new Error(`Notion(${pageId})タイトル空`);

  const dateProp = props[NOTION_PROPS.date]?.date;
  if (!dateProp?.start) throw new Error(`Notion(${pageId})日付不正`);

  const { start, end, isAllDay, timeZone } = parseNotionDate(dateProp);
  const resource = {
    summary,
    colorId:            isDone ? GC_COLOR_DONE : GC_COLOR_DEFAULT,
    start: {},
    end:   {},
    extendedProperties: { private: { [GC_EXT_PROP_NOTION_PAGE_ID]: pageId } }
  };

  if (isAllDay) {
    resource.start.date = start.toISOString().split('T')[0];
    const gcEnd = new Date(end ? end.getTime() : start.getTime());
    gcEnd.setDate(gcEnd.getDate() + 1);
    resource.end.date = gcEnd.toISOString().split('T')[0];
  } else {
    resource.start.dateTime = start.toISOString();
    resource.end.dateTime   = end ? end.toISOString() : new Date(start.getTime() + 3600000).toISOString();
    const tz = timeZone || Session.getScriptTimeZone();
    resource.start.timeZone = tz;
    resource.end.timeZone   = tz;
  }
  return resource;
}

function parseGcDates(gcStart, gcEnd) {
  let start, end, isAllDay = false;
  try {
    if (gcStart.dateTime) {
      start = new Date(gcStart.dateTime);
      if (gcEnd?.dateTime) end = new Date(gcEnd.dateTime);
      isAllDay = false;
    } else if (gcStart.date) {
      start = new Date(gcStart.date + 'T00:00:00Z');
      if (gcEnd?.date) {
        const exclEnd = new Date(gcEnd.date + 'T00:00:00Z');
        end = new Date(exclEnd.getTime() - 86400000);
      } else { end = new Date(start.getTime()); }
      isAllDay = true;
    }
    if (start && end && !isNaN(start.valueOf()) && !isNaN(end.valueOf()) && end < start) end = new Date(start.getTime());
    if (start && isNaN(start.valueOf())) start = null;
    if (end   && isNaN(end.valueOf()))   end   = null;
  } catch (e) {
    Logger.log(`GC日付パースエラー:${e}`);
    start = null; end = null;
  }
  return { startDate: start, endDate: end, isAllDay };
}

function parseNotionDate(notionDateProp) {
  let start, end, isAllDay = false, timeZone = null;
  try {
    if (!notionDateProp || !notionDateProp.start) return { start: null, end: null, isAllDay, timeZone };
    const startStr = notionDateProp.start;
    const endStr   = notionDateProp.end;
    timeZone = notionDateProp.time_zone;
    if (startStr.includes('T')) {
      start = new Date(startStr);
      if (endStr && endStr.includes('T')) end = new Date(endStr);
      else if (endStr) end = new Date(endStr + 'T00:00:00' + (timeZone ? '' : 'Z'));
      isAllDay = false;
    } else {
      start = new Date(startStr + 'T00:00:00Z');
      if (endStr) end = new Date(endStr + 'T00:00:00Z');
      else end = new Date(start.getTime());
      isAllDay = true; timeZone = null;
    }
    if (start && end && !isNaN(start.valueOf()) && !isNaN(end.valueOf()) && end < start) end = new Date(start.getTime());
    if (start && isNaN(start.valueOf())) start = null;
    if (end   && isNaN(end.valueOf()))   end   = null;
  } catch (e) {
    Logger.log(`Notion日付パースエラー:${e}`);
    start = null; end = null;
  }
  return { start, end, isAllDay, timeZone };
}

function getNotionDateTimeString(dateObj, isAllDay) {
  if (!dateObj || !(dateObj instanceof Date) || isNaN(dateObj.valueOf())) return null;
  try {
    if (isAllDay) {
      const y = dateObj.getUTCFullYear();
      const m = (dateObj.getUTCMonth() + 1).toString().padStart(2, '0');
      const d = dateObj.getUTCDate().toString().padStart(2, '0');
      return `${y}-${m}-${d}`;
    } else { return dateObj.toISOString(); }
  } catch (e) { Logger.log(`Notion日付文字列変換エラー:${e}`); return null; }
}

// ============================================================
// --- トリガー設定関数 ---
// ============================================================

function setupTrigger() {
  deleteTriggers();
  try {
    ScriptApp.newTrigger(TRIGGER_FUNCTION_NAME).timeBased().everyMinutes(5).create();
    Logger.log(`トリガーを設定しました: ${TRIGGER_FUNCTION_NAME} を5分ごとに実行します。`);
  } catch (e) { Logger.log(`トリガーの設定に失敗しました: ${e}`); }
}

function deleteTriggers() {
  const triggers = ScriptApp.getProjectTriggers();
  let deletedCount = 0;
  triggers.forEach(trigger => {
    if (trigger.getHandlerFunction() === TRIGGER_FUNCTION_NAME &&
        trigger.getEventType() === ScriptApp.EventType.CLOCK) {
      ScriptApp.deleteTrigger(trigger);
      deletedCount++;
      Logger.log(`既存のトリガー(ID:${trigger.getUniqueId()})を削除しました。`);
    }
  });
  Logger.log(deletedCount > 0
    ? `${deletedCount}件の既存トリガーを削除しました。`
    : "削除対象の既存トリガーは見つかりませんでした。");
}

function initializeSyncState() {
  if (!SCRIPT_LOCK.tryLock(MAX_LOCK_WAIT_SECONDS * 1000)) { Logger.log("[initializeSyncState] ロック取得失敗、スキップ"); return; }
  try {
    const scriptProps = PropertiesService.getScriptProperties();
    scriptProps.deleteProperty(RUNNING_FLAG_KEY);
    Logger.log('[initializeSyncState] 実行中フラグをリセットしました。');
  } finally { SCRIPT_LOCK.releaseLock(); }
}

// ============================================================
// --- 重複防止ヘルパー ---
// ============================================================

function findNotionPageByTitleAndDate(title, date) {
  if (!title || !date) return null;
  const dateOnly = date.includes('T') ? date.slice(0, 10) : date;
  const payload = {
    filter: { and: [
      { property: NOTION_PROPS.name, title: { equals: title } },
      { property: NOTION_PROPS.date, date:  { equals: dateOnly } }
    ]},
    page_size: 1
  };
  try {
    const response = callNotionApi(`/databases/${NOTION_DATABASE_ID}/query`, 'post', payload);
    return response.results?.[0] ?? null;
  } catch (e) { Logger.log(`[findNotionPageByTitleAndDate] エラー: ${e}`); return null; }
}

function findGcEventByTitleAndDate(title, startDateStr) {
  if (!title || !startDateStr) return null;
  const start   = new Date(startDateStr);
  const timeMin = new Date(start.getFullYear(), start.getMonth(), start.getDate(),  0,  0,  0).toISOString();
  const timeMax = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 23, 59, 59).toISOString();
  const options = { timeMin, timeMax, singleEvents: true, q: title };
  try {
    const response = Calendar.Events.list(CALENDAR_ID, options);
    if (response.items && response.items.length > 0) {
      return response.items.find(item => {
        const { title: pureGcTitle } = extractTagsFromGcTitle(item.summary || "");
        return (pureGcTitle === title || item.summary === title) && item.status !== 'cancelled';
      });
    }
  } catch (e) { Logger.log(`[findGcEventByTitleAndDate] エラー: ${e}`); }
  return null;
}

// ============================================================
// --- デバッグ用ヘルパー ---
// ============================================================

function checkNotionProperties() {
  const response = callNotionApi(`/databases/${NOTION_DATABASE_ID}`, 'get');
  const props = response.properties;
  Object.keys(props).forEach(key => {
    Logger.log(`プロパティ名: "${key}" / 種類: ${props[key].type}`);
  });
}

function checkRunningFlag() {
  const scriptProps = PropertiesService.getScriptProperties();
  const flag = scriptProps.getProperty(RUNNING_FLAG_KEY);
  if (flag) {
    Logger.log(`実行中フラグあり: ${new Date(parseInt(flag, 10)).toLocaleString()} に設定`);
  } else {
    Logger.log('実行中フラグなし（正常）');
  }
}

function forceResetRunningFlag() {
  PropertiesService.getScriptProperties().deleteProperty(RUNNING_FLAG_KEY);
  Logger.log('実行中フラグを強制リセットしました。');
}
// ============================================================
// --- 孤立GCイベント クリーンアップ ---
// ============================================================

/**
 * Notionに対応ページが存在しないGCイベントを検出・削除する
 * 手動実行用（トリガーには設定しない）
 * 実行前にログで確認できるDRY_RUNモードあり
 */
function cleanupOrphanedGcEvents() {
  //const DRY_RUN = true; // ★ true=削除せずログのみ / false=実際に削除
  const DRY_RUN = false; // ★ true=削除せずログのみ / false=実際に削除
  
  Logger.log(`=== 孤立GCイベント クリーンアップ開始 (DRY_RUN: ${DRY_RUN}) ===`);

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const syncEndDate = new Date(today);
  syncEndDate.setDate(syncEndDate.getDate() + SYNC_RANGE_DAYS);

  // GCイベントを全取得
  const events = getAllGcEventsInRange(today, syncEndDate, new Date().getTime());
  if (!events) {
    Logger.log('GCイベントの取得に失敗しました。');
    return;
  }
  Logger.log(`GCイベント取得完了: ${events.length} 件`);

  let orphanCount = 0;
  let deletedCount = 0;
  let skippedCount = 0;

  for (const event of events) {
    if (event.status === 'cancelled') continue;

    const eventId           = event.id;
    const eventTitle        = event.summary || '(タイトルなし)';
    const eventDate         = event.start?.date || event.start?.dateTime?.slice(0, 10) || '不明';
    const notionPageIdInGc  = event.extendedProperties?.private?.[GC_EXT_PROP_NOTION_PAGE_ID];

    let isOrphaned = false;
    let reason     = '';

    // ① GCイベントにNotionページIDが記録されていない
    if (!notionPageIdInGc) {
      // NotionをGC Event IDで検索して確認
      const pageByGcId = findNotionPageByGcEventId(eventId);
      if (!pageByGcId) {
        isOrphaned = true;
        reason     = 'GCイベントにNotionIDなし＆GC IDでNotion検索しても見つからない';
      } else if (pageByGcId.archived) {
        isOrphaned = true;
        reason     = `対応Notionページがアーカイブ済み (Notion: ${pageByGcId.id})`;
      } else {
        // 生きているNotionページが見つかった → 紐付けが切れているだけなので修復
        Logger.log(`[紐付け修復] GC(${eventId})「${eventTitle}」→ Notion(${pageByGcId.id})に紐付け`);
        if (!DRY_RUN) {
          addNotionPageIdToGcEvent(eventId, pageByGcId.id);
          updateNotionWithGcEventId(pageByGcId.id, eventId);
        }
        skippedCount++;
        continue;
      }
    }

    // ② GCイベントにNotionページIDが記録されている場合 → そのページを確認
    if (!isOrphaned && notionPageIdInGc) {
      const page = getNotionPageById(notionPageIdInGc);
      if (!page) {
        isOrphaned = true;
        reason     = `対応NotionページID(${notionPageIdInGc})が存在しない`;
      } else if (page.archived) {
        isOrphaned = true;
        reason     = `対応Notionページがアーカイブ済み (Notion: ${notionPageIdInGc})`;
      }
    }

    if (isOrphaned) {
      orphanCount++;
      Logger.log(`🗑️ 孤立イベント発見: 「${eventTitle}」 日付:${eventDate} GC ID:${eventId}`);
      Logger.log(`   理由: ${reason}`);

      if (!DRY_RUN) {
        if (deleteGcEvent(eventId)) {
          deletedCount++;
          Logger.log(`   → 削除完了`);
        } else {
          Logger.log(`   → 削除失敗`);
        }
      } else {
        Logger.log(`   → DRY_RUNのためスキップ`);
      }
    }
  }

  Logger.log(`=== クリーンアップ完了 ===`);
  Logger.log(`孤立イベント: ${orphanCount} 件`);
  if (!DRY_RUN) {
    Logger.log(`削除完了: ${deletedCount} 件`);
  } else {
    Logger.log(`※ DRY_RUN=true のため実際の削除は行っていません`);
    Logger.log(`※ 削除を実行するには DRY_RUN を false に変更して再実行してください`);
  }
  Logger.log(`紐付け修復: ${skippedCount} 件`);
}
// ============================================================
// --- アーカイブ済みNotionページに対応するGCイベントの自動削除 ---
// メイン同期から呼ぶ軽量版。GCイベント側のnotionPageIdを起点に確認するため、
// Notionのqueryがアーカイブ済みを返さない問題を回避できる。
// ============================================================
function deleteGcEventsForArchivedNotionPages(gcEvents, sharedNotionPages, scriptStartTime) {
  if (!gcEvents || gcEvents.length === 0) return;

  // 今回のqueryで取得できた（=アーカイブされていない）ページIDの集合
  const activePageIds = new Set();
  for (const p of sharedNotionPages) {
    if (p && p.id && !p.archived) activePageIds.add(p.id);
  }

  let deleted = 0, checked = 0;
  // 同一ページIDの個別確認結果をキャッシュ（GC API/Notion APIの無駄打ちを防ぐ）
  const pageStateCache = new Map(); // pageId -> 'archived' | 'active' | 'missing'

  for (const event of gcEvents) {
    if (isTimeRunningOut(scriptStartTime)) return;
    if (event.status === 'cancelled') continue;

    const eventId = event.id;
    const notionPageId = event.extendedProperties?.private?.[GC_EXT_PROP_NOTION_PAGE_ID];
    if (!notionPageId) continue; // 紐付け情報がなければここでは扱わない（既存ロジックに任せる）

    // 同期範囲のqueryで「生きている」と確認できたページは即スキップ（高速パス）
    if (activePageIds.has(notionPageId)) continue;

    // queryに出てこない＝アーカイブ済み or 範囲外 or 削除済みの可能性。個別確認する。
    let state = pageStateCache.get(notionPageId);
    if (!state) {
      const page = getNotionPageById(notionPageId);
      if (!page) state = 'missing';
      else if (page.archived) state = 'archived';
      else state = 'active';
      pageStateCache.set(notionPageId, state);
    }
    checked++;

    if (state === 'archived' || state === 'missing') {
      Logger.log(`[アーカイブ掃除] GC(${eventId})「${event.summary || ''}」→ Notion(${notionPageId})が${state}。GCイベントを削除します。`);
      if (deleteGcEvent(eventId)) deleted++;
    }
    // state === 'active' は、単に同期範囲外で日付が動いただけ等。ここでは消さない。
  }

  Logger.log(`[アーカイブ掃除] 個別確認=${checked}件, GC削除=${deleted}件`);
}