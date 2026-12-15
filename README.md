# bemani-scraper

零外部相依的 BEMANI e-amusement 機台成績抓取工具。透過你平常已登入 KONAMI ID 的瀏覽器（Chrome 擴充功能或 Bookmarklet），安全讀取 **SOUND VOLTEX**、**beatmania IIDX**、**pop'n music**、**jubeat** 與 **DDR** 的遊玩資料，並在本地 `out/` 目錄存成結構化 JSON 快照。

本工具不使用無頭瀏覽器或自動化帳號登入，不保存帳號密碼或 Cookie，也不包含任何反偵測或驗證碼繞過程式碼。

## 支援的機台與資料

機台網址與版本設定集中於 [config/sites.json](config/sites.json)。

| 機台 ID | 對應版本 | 個人資料欄位 | Basic Course 抓取內容 | Premium Course 額外優勢 |
| :--- | :--- | :--- | :--- | :--- |
| `sdvx` | SOUND VOLTEX ∇ (`vii`) | `player_id`、`player_name`、`volforce`、`play_count`、`skill_level` | 樂曲分數與燈號，並增量抓取 `data_detail.html` 補齊等級與 EX score | 單次 POST 下載官方 CSV，補齊 `level`、`ex_score`、`grade`、`play_count`、`clear_count`、`uc_count`、`puc_count` |
| `iidx` | beatmania IIDX 34 ZINRAI (`34`) | `dj_name`、`iidx_id`、`play_count`、`area`、`dan_rank`、`dan_rank_dp` | 由 `series.html` 抓取 SP / DP 成績，並抓取 Rival Bingo（`scores.bingo`） | 透過 `score_download.html` 下載 SP / DP CSV，補齊 `level`、`miss_count`、`version`、`genre`、`artist`、`play_count`、`last_played_at` |
| `popn` | pop'n music High☆Cheers!! (`popn29`) | `player_name`、`player_id`、`popn_class`、`play_count` | 樂曲成績、曲風、作曲者、獎牌與評價，並透過 `mu_lv.html` 補齊等級 | 同 Basic 路線（無額外 CSV） |
| `jubeat` | jubeat beyond the Ave. (`beyond`) | `player_name`、`player_id`、`jubility` | BSC / ADV / EXT 分數與燈號，並增量抓取明細頁補齊 `level` 與 `music_rate` | 同 Basic 路線（無額外 CSV） |
| `ddr` | DanceDanceRevolution WORLD (`ddrworld`) | `player_name`、`player_id`、`play_count`、`flare_skill`、`flare_skill_dp`、`dan_rank`、`dan_rank_dp` | SP / DP 成績、Flare Skill 對象曲（classic / white / gold）、段位認定，並增量補齊單曲等級與遊玩次數 | Basic 即支援上述全部內容 |

### GITADORA GALAXY WAVE DELTA（實驗性，預設不抓取）

在 Chrome 擴充功能勾選「GITADORA（Skill 對象曲）」或用 Bookmarklet 搭配
`node src/cli.mjs collect --only gitadora`。首次測試建議加上 `--skip-meta`，只讀取個人資料與四張 Skill 表。

- GuitarFreaks（GUITAR／BASS）與 DrumMania（DRUM）各取 HOT、OTHER 前 25 首。範圍限 Skill 對象曲，未涵蓋全部遊玩紀錄。
- `out/gitadora/latest.scores.json` 的 `profile` 提供玩家名稱與 `gf_skill`、`dm_skill`。`charts` 每筆含曲名、樂器、難度、等級、組別、排名、達成率（百分比）及單曲 Skill。
- 預設依序讀取對象曲明細（最多 100 頁），補上實際分數、最大連擊、通關狀態、評價與遊玩／通關次數。`--max-pages N` 限制明細頁數。`charts_with_score` 只計入有正分的明細，不會把達成率或 Skill 當成分數。
- 若取得的明細數大幅減少（例如完整抓取後改用 `--skip-meta`），既有資料保護機制可能回報 `suspect`。測試時可另加 `--out-dir out/gitadora-test`，避免影響正式快照。

## 運作原理

```text
+----------------------------------+        http://127.0.0.1:7573        +---------------------------+
| 你的日常瀏覽器（Chrome / Safari）  | <--------------------------------> | 本機 Node.js Bridge 伺服器  |
| 已登入 https://p.eagate.573.jp/   |    傳送任務 / 回傳唯讀 HTML 或 CSV     | 解析、驗證並寫入 out/ 與 data/ |
+----------------------------------+                                     +---------------------------+
```

所有對 `p.eagate.573.jp` 的唯讀請求都在你平常使用的瀏覽器分頁內執行，直接使用現有的登入工作階段。本機 Node.js 程式無需安裝任何第三方套件（沒有 `node_modules`），只負責排程請求、解析頁面並把結果寫入硬碟。

## 事前準備

- **Node.js 20 以上版本**：執行 `node -v` 確認版本，本專案不需執行 `npm install`。
- **KONAMI ID 與 e-amusement pass**：需已綁定使用中的卡片並有對應機台遊玩紀錄。
- **e-amusement Basic Course（月費 330 日圓）**：Konami 官網要求加入 Basic Course 才能讀取詳細成績頁；若另有加入 **Premium Course（Basic + Premium 合計 660 日圓）**，程式會自動偵測並切換至 SDVX 與 IIDX 高速 CSV 路線。

## 快速開始

先取得專案程式碼：

```bash
git clone https://github.com/stu00608/bemani-scraper.git
cd bemani-scraper
```

以下三種方式擇一即可。

### 方式 A：Chrome 擴充功能（推薦，支援一鍵抓取與每日自動排程）

適用 Chrome、Arc、Edge 或其他支援 Manifest V3 的 Chromium 瀏覽器。

1. 在專案目錄啟動本機接收端（監聽 `http://127.0.0.1:7573`）：

```bash
npm run serve
```

2. 在瀏覽器開啟 `chrome://extensions`，打開右上角「開發人員模式」。
3. 點選「載入未封裝項目」，選擇本專案底下的 `extension/` 資料夾。
4. 在同一個瀏覽器視窗登入 `https://p.eagate.573.jp/`。
5. 點擊瀏覽器右上角的 **BEMANI Score Collector** 圖示：
   - 勾選要抓取的機台後，按「立即抓取成績」即可開始。
   - 若要自動化，勾選「每天自動抓取」並設定時間（建議設在 `12:30`，避開日本時間 05:00 至 07:00 Konami 例行維護）。

### 方式 B：Bookmarklet 單次抓取（適用 Safari / Firefox，免裝擴充功能）

1. 在瀏覽器開啟並手動登入 `https://p.eagate.573.jp/`。
2. 在終端機執行單次等待抓取指令（可加 `--only` 指定機台）：

```bash
npm run scrape
# 只抓特定機台範例：
node src/cli.mjs collect --only sdvx,iidx
```

3. 首次設定時，在瀏覽器開啟 `http://127.0.0.1:7573/`，把畫面上的 **BEMANI Scrape** 按鈕拖進書籤列。
4. 切回已登入的 `p.eagate.573.jp` 分頁，點一下 **BEMANI Scrape** 書籤。頁面右下角會顯示進度條，完成後終端機自動結束並輸出 JSON 摘要。

### 方式 C：交給 AI 工具自動設定與查詢成績

本專案內建 [.agents/skills/bemani-scores/SKILL.md](.agents/skills/bemani-scores/SKILL.md)（並於 `.claude/skills/bemani-scores` 建立符號連結）。你可以把這段提示詞貼給 Claude Code、Cursor、Codex 或 Antigravity：

```text
請幫我設定 bemani-scraper 這個零相依專案來抓取我的 BEMANI 機台成績：
1. 先確認系統已安裝 Node.js >= 20（本專案無需 npm install）。
2. 參考 examples/cron-and-launchd.md 幫我啟動或建立開機自動執行的本機接收服務 npm run serve（監聽 http://127.0.0.1:7573）。
3. 接著引導我完成以下其中一種瀏覽器端設定：
   - 方式 A（Chrome / Arc / Edge 推薦）：打開 chrome://extensions 開啟開發人員模式，載入本專案的 extension/ 資料夾，並在平常使用的瀏覽器登入 https://p.eagate.573.jp/，即可一鍵手動抓取或在彈窗內開啟每日定時抓取（避開日本時間 05:00 至 07:00 維護）。
   - 方式 B（Safari / Firefox 或單次抓取）：執行 npm run scrape，開啟 http://127.0.0.1:7573/ 將按鈕拖進書籤列，登入 https://p.eagate.573.jp/ 後點一下書籤。
4. 我抓取完成一次後，讀取 out/status.json 與 out/sdvx/latest.json 確認結果。
5. 未來我詢問成績、Volforce、燈號、段位或進步進度時，請閱讀 .agents/skills/bemani-scores/SKILL.md 來讀取 out/。
```

## 背景常駐與每日排程（macOS）

若希望開機後自動在背景執行 `npm run serve` 並搭配 Chrome 擴充功能的每日定時抓取，請依 [examples/cron-and-launchd.md](examples/cron-and-launchd.md) 建立 macOS `launchd` 設定檔（`~/Library/LaunchAgents/com.user.bemani-bridge.plist`）。

請維持每日最多抓取一次，並避開日本時間 05:00 至 07:00 的 Konami 例行維護時段。

## Basic 與 Premium Course 雙軌模式（自動偵測）

每次執行前會解析 Konami 頁面內的 `ea_common_template.userstatus.state.course.eaPREMIUM`：

- **僅有 Basic Course**：自動使用純 HTML 增量路線，僅針對新增曲目或分數變動的歌曲補抓明細並快取至 `data/<game>/chart-meta.json`。
- **具備 Premium Course**：
  - **SDVX** 改由 `download/index.html` 單次 POST 下載完整 CSV，省去新帳號或改版重抓時上千頁的 `data_detail.html` 請求。
  - **IIDX** 改由 `score_download.html` 下載 SP / DP CSV（僅 2 次請求）。
  - 若 Premium 端點臨時不可用或回傳異常，程式會自動退回原本的 HTML 路線。
- **強制測試 HTML 路線**：加上 `--no-premium` 參數即可停用 CSV 雙軌模式。

## 輸出檔案結構

所有抓取結果與增量快取都儲存在本地，且已列入 `.gitignore`，不會被 Git 追蹤或上傳：

```text
out/
  status.json                  # 全域登入狀態、是否具備 Premium，以及各機台最後執行結果
  daily-last.json              # 最近一次執行完整摘要
  <game>/
    latest.json                # 最新一次成功快照的摘要與個人檔案總覽
    latest.scores.json         # 最新一次完整成績陣列（含 profile 與 charts）
    snapshots/<timestamp>/     # 不可變歷史快照（raw/ 原始檔、scores.json、run.json）
data/
  <game>/chart-meta.json       # SDVX / pop'n / jubeat / DDR 譜面等級與明細增量快取
```

執行以下指令可隨時檢查本機接收端與最近一次抓取狀態：

```bash
npm run status
```

## 常用 CLI 指令與參數

| 指令 | 用途 |
| :--- | :--- |
| `npm run serve`（`node src/cli.mjs serve`） | 啟動常駐本機接收端，預設監聽 `http://127.0.0.1:7573` |
| `npm run scrape`（`node src/cli.mjs collect`） | 啟動單次等待模式，收到瀏覽器端執行一次後自動結束並印出摘要 |
| `npm run status`（`node src/cli.mjs status`） | 查看 `http://127.0.0.1:7573/api/status` 與 `out/status.json` |
| `node src/cli.mjs reparse --game <game> --snap <dir>` | 直接使用本地已保存的 `raw/` 快照重新解析，不對 Konami 發出任何請求 |

可用參數（適用於 `serve` 與 `collect`，其中 `scrape` 為 `collect` 的別名）：

| 參數 | 說明 |
| :--- | :--- |
| `--only sdvx,iidx,...` | 只抓取指定機台（可用值：`sdvx`、`iidx`、`popn`、`jubeat`、`ddr`、`gitadora`） |
| `--skip popn,...` | 跳過指定機台 |
| `--no-premium` | 即使帳號有 `eaPREMIUM`，仍強制使用 Basic HTML 路線 |
| `--skip-meta` | 跳過譜面明細與等級的增量補齊 |
| `--force-meta` | 忽略現有 `chart-meta.json`，強制重新抓取所有譜面明細 |
| `--current-only` | 僅抓取當代版本曲目（適用 IIDX 與 pop'n） |
| `--max-pages <n>` | 限制每個機台或模式的翻頁上限（適合快速測試） |
| `--port <port>` | 指定本機接收端連接埠（預設 `7573`；`collect` 支援 `--port 0` 自動配埠） |
| `--out-dir <dir>` | 自訂輸出資料夾路徑（預設 `out`） |
| `--connect-timeout-ms <ms>` | `collect` 模式等待瀏覽器連線逾時毫秒數（預設 `90000`） |
| `--hook <path>` | 抓取完成後執行的 `.mjs` 模組或可執行腳本（也可透過 `BEMANI_POST_HOOK` 環境變數指定） |
| `--notify-on-expire` | 在 macOS 偵測到 `login_expired`、`no_eapass` 或 `captcha_or_blocked` 時跳出系統通知 |

## 安全性與資料保護

- **僅監聽本機迴路位址**：Bridge 伺服器只綁定 `127.0.0.1`，不對區域網路或外網開放。
- **嚴格 Origin 檢查**：只允許來自 `https://p.eagate.573.jp`、瀏覽器擴充功能（`chrome-extension://`、`moz-extension://`）或同埠本機頁面的請求，其他來源一律回傳 HTTP `403`。
- **低頻唯讀請求**：請求之間內建 600 至 1100 毫秒隨機延遲；`popn` 等級頁之間為 350 至 650 毫秒；IIDX 僅使用列表讀取所需的唯讀 POST。
- **數量異常保護（Drop Guard）**：若單次解析到的有分數曲目數較前一次成功快照驟降超過 20%（或同模式下總譜面數驟降超過 20%），會標記為 `suspect`，保留原本的 `latest.json` 與 `latest.scores.json` 不被覆寫。
- **並發鎖定**：透過 `out/.scrape.lock` 防止多個流程同時寫入並自動清理過期 PID 鎖。

## 狀態碼與排錯（Exit Codes）

每次請求前與過程中都會剝除 `<script>` 與 `<style>` 標籤再檢視頁面文字與 `ea_common_template.userstatus`，避免頁面內嵌錯誤字典造成誤判。

| `status` | Exit Code | 行為 | 處理方式 |
| :--- | :--- | :--- | :--- |
| `ok` | `0` | 寫入不可變快照與 `latest.json` | 正常完成 |
| `no_playdata` | `0` | 跳過該機台、繼續其他機台 | 目前卡片尚未遊玩過該機台，屬正常狀態 |
| `suspect` | `1` | 僅寫入該次快照 `run.json`，不覆寫 `latest.json` | 解析數量驟降超過 20%，檢查 `raw/` 快照或改版網頁變動 |
| `login_expired` | `10` | 立即中止本次執行 | 在瀏覽器重新登入 `https://p.eagate.573.jp/gate/p/login.html` |
| `no_eapass` | `11` | 立即中止本次執行 | 前往官網綁定或切換使用中的 e-amusement pass |
| `subscription_required` | `12` | 跳過該機台、繼續其他機台 | 需加入 e-amusement Basic Course（月費 330 日圓） |
| `version_outdated` | `13` | 跳過該機台並提示網址過期 | 機台改版時更新 [config/sites.json](config/sites.json) 的版本設定 |
| `profile_locked` | `14` | 立即中止 | 已有另一個抓取流程正在執行 |
| `maintenance` | `20` | 立即中止本次執行 | Konami 系統維護中（常見於日本時間 05:00 至 07:00），稍後再試 |
| `captcha_or_blocked` | `21` | 立即中止本次執行 | 遇到驗證或限流，立即停止並在瀏覽器手動確認 |
| `network_error` | `22` | 立即中止本次執行 | 檢查網路連線或確認瀏覽器請求是否逾時 |

## 進階用法與維護

### 機台大改版時更新網址

Konami 推出新代數時，只需更新 [config/sites.json](config/sites.json) 內對應機台的 `version_label`、`version_slug`、`hub` 與 `playdata_base`（IIDX 另含 `series_post.list_for_current_version`），不需改動主程式。

### 擴充後處理 Hook（上傳雲端或第三方同步）

核心專案不綁定任何外部雲端或第三方帳號服務。若要在每次抓取結束後自動觸發同步腳本，可透過 `--hook` 或 `BEMANI_POST_HOOK` 掛載處理模組，範例介面見 [examples/post-scrape-hook.example.mjs](examples/post-scrape-hook.example.mjs)。

### 執行測試

使用 Node.js 內建測試執行器（無需額外安裝套件）：

```bash
npm test
```
