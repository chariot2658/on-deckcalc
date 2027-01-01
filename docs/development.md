# 開發與驗收

所有指令都在 `deckcalc/` 執行。網站使用傳統瀏覽器腳本，修改後重新整理即可，不用打包。要檢查畫面，可在 Windows 執行 `start.cmd`，或執行 `python serve.py 8766` 後開啟 [本機網站](http://127.0.0.1:8766/)。不同主機名或連接埠各有獨立的瀏覽器儲存空間。

## 選擇測試

| 要檢查的範圍 | 指令 | 資料需求 |
| --- | --- | --- |
| 快照分配、分數上界、三種模式、比較及介面狀態 | `node test/run.js --offline` | 只需 Node.js 22 以上 |
| 公式、卡池、譜面、回放與網頁載入 | `node test/run.js --data` | 主資料、歌曲和完整回放 |
| 上述兩組 | `node test/run.js` | 同上 |
| 一併驗證全譜面轉判、兩種 COMBO 快照和多核心重算 | `node test/run.js --extended` | 同上 |
| 查看 Node 測試項目 | `node test/run.js --extended --list` | 無需遊戲資料 |
| 缺譜、補齊與回放資料篩選 | `python -I test/build-music-data.test.py` | Python 3 標準函式庫，CI 離線階段另跑 |

[README 的安裝步驟](../README.md#開發)列出下載方式。主資料放在 `../moenotes-masterdata/`，四區技能覆蓋會讀取台港澳、日、英、韓四區。歌曲資料是 `../data/music-data.json`，相符的 `../data/gekisou-levels.json` 可免去部分重新量測。回放放在 `../data/replay/`。更新歌曲資料後重跑 `node test/fetch-replay.js`，下載對應版本並補齊音符。完整測試與 Edge 測試站都會執行 [verify-data.js](../test/verify-data.js)，核對 manifest、引擎 JavaScript、WASM 與整份回放資料的 SHA-256，並確認譜面數和 ID。含音符的檔案使用 `chartSource.deckSha256` 核對。

新增測試命名為 `test/*.test.js`，會自動加入資料測試。如果只依賴倉庫內的檔案，將檔名加入 [run.js](../test/run.js) 的 `offline`，兩組測試各跑一次即可。每個測試檔在獨立程序執行，最多兩個同時跑。延伸測試逐項執行，一項失敗仍會跑完其餘項目，最後回報失敗。CI 使用相同入口，離線測試不受外部資料下載影響。

## 從哪裡改

| 修改內容 | 程式入口 | 優先核對 |
| --- | --- | --- |
| 綜合力、卡片等級、主資料 | `core/power.js` | `power.test.js` 的實測隊伍、逐欄位單精度取整與挑戰參數加成 |
| 激奏技能、JUST 判定範圍、COMBO 與 LUCK | `core/gekisou.js` | `gekisou.test.js` 和 `luck.test.js` 比對回放，也能用 `node test/compare-support.js 舊版目錄/engine.js` 比對全卡池的支援技能 |
| 準度、斷 combo、轉判重疊 | `core/accuracy.js`、`search/protection.js`、`simulate.js` | `great.test.js`、`protection.test.js`、`reward-replay.test.js`，全 Perfect 的原始樣本只能調整一次 |
| 配隊、上界及同分順序 | `engine.js`、`search/sets.js`、`search/assignment.js`、`search/score.js`、`search/room.js` | 小卡池窮舉，保留相同角色限制、隊長位置、必帶卡和浮點加總順序 |
| 試煉與跳過 | `search/trial.js`、`ui/trial.js`、`search/skip.js` | 手選歌曲、混合目標同場命中、開紀錄與領加成的隊伍分開驗證 |
| 搜尋範圍、回放與平行計算 | `search/budget.js`、`ui/worker-client.js`、`worker.js`、`simworker.js` | 三種模式、同批樣本、公平比較、單執行緒備援與重算 |
| 設定、卡池、結果與匯入 | `app.js`、`ui/schedule.js`、`ui/results.js`、`ui/comparison.js`、`ui/import.js` | 更改條件後原結果仍用原設定，過期回覆不得寫入其他設定檔。`import-session.test.js` 檢查取消讀圖、未勾選卡片、重複卡與等級衝突 |

`engine.js` 是 Node 和網站共用的公開 API。新增核心腳本時，請檢查 Node 的 `require`、`index.html` 與兩個 Worker 的 `importScripts`。`search/score.js` 的單曲上界使用 `search/assignment.js`，兩者在網頁和 Worker 中都依此順序載入。介面腳本要放在 `app.js` 前面。`test/scripts.js` 直接讀取網頁上的順序，`browser-scripts.test.js` 也會在沒有 Node 全域變數的環境中載入兩個 Worker。

斷 combo 次數要使用轉判前的值。搜尋依快照的轉判上限分開計算可能的連擊長度，共用卡片與活動加成。用全 Perfect 分數結算時傳入 `Engine.rewardModel(input, deck.chart, deck.breakLimit)`，再將 `deck.greatScale` 當作回傳函式的第四個參數。相同歌曲不同轉判上限不能共用同一份評級分布。

### 搜尋與回放的共用狀態

- 同一個 Worker 依收到的順序處理搜尋和預存隊伍。一次預存請求通常最多同時執行兩個搜尋。公開房自動估計對手、全 Perfect、無斷連且至少 64 首歌的活動收益搜尋可使用五或六個輔助 Worker。一隊打全部按成員組合分三份，逐曲搜尋依歌曲分一或兩份。先用所有可選譜面篩選卡池，再分工。單一歌曲的所有難度必須由同一個 Worker 處理。空出的 Worker 可先做已選定隊伍的回放，分工失敗時補算未完成的部分。
- 大型公開房快速模式先求各組預存隊伍，排名和顯示都用五局。回放完成後由 `progress` 傳回 `groups`，最終結果沿用相同隊伍。逐曲和全曲的比較完成後才快取完整結果。切換設定檔會終止舊 Worker，變更條件時不得沿用過期進度。測速加上 `--expect-preview` 可要求首次計算先收到四組隊伍，並比對最終內容。
- 五人房平均名次、JUST 率 50% 的 COMBO 單技能量測和台港澳最近三期挑戰活動的快照技能量測隨歌曲資料產生。使用測試資料時，可在下載完整回放後執行 `node tools/combo-samples.js`，更新本機網站和 Node 共用的 `music-data/combo-samples.json` 和 `music-data/challenge-samples.json`。缺檔或不相符時會改用即時量測。這兩份檔案不含個人卡池，不提交到 Git。
- 私人房衝分先取總榜候選，再補上入圍歌曲各自的估分第一名。回放完整時，先按準度調整後的平均分數排序。總榜每組成員只保留一首，逐曲榜每首只保留一隊。因此同一組成員可以在兩首歌都勝出。部分回放失敗時，整批沿用估分，下一次只重試缺少的樣本。
- 預存隊伍的樣本依種子與出場順序的索引寫入。COMBO 加成、COMBO 名次和快照技能三種量測快取各保留最近使用的 512 筆。每次計算保留自己的譜面資料，即使本次請求超過上限也能完成。測試見 `worker-cache.test.js`、`saved.test.js` 和 `helper-pool.test.js`。

## 驗證效能變更

先把基準輸出放進 Git 忽略的 `.speed/`。以下範例固定開放時間、最高等級和範例卡池。第一行建立目錄，只需執行一次。

```sh
mkdir .speed
node test/speed.js --quick --helpers --score --repeat --changed --check-cache --roster=presets/my-roster.json --now=2026-12-12T04:00:00Z --max-level=27 --out=.speed/before.json
node test/speed.js --quick --helpers --score --repeat --changed --check-cache --roster=presets/my-roster.json --now=2026-12-12T04:00:00Z --max-level=27 --compare=.speed/before.json
node test/speed.js --quick --helpers --score --fail-search --changed --roster=presets/my-roster.json --now=2026-12-12T04:00:00Z --max-level=27 --compare=.speed/before.json
```

第二行在改動前跑，第三、四行在改動後跑。最後一行會刻意讓一個搜尋工作失敗，確認重算後輸出仍一致。比較包含逐首歌曲、譜面、隊長、成員、快照、收益和 98% Perfect 的重算，排除計時與工作量統計。若有差異，先對照開頭印出的資料與卡池雜湊。

加入 `--pick --score` 可驗證私人房的出場順序回放與歌曲表，搭配 `--fail-task=orderScores` 會模擬回放工作失敗。以 `--all --breaks=2` 測試整場 BAD／MISS 轉 GOOD 的快照分配。限制歌曲時可用 `--songs=100054,100017`，只比指定歌曲請另設輸出檔名。

完整量測時拿掉 `--quick` 及 `--check-cache`。拿掉 `--score` 可測活動點數，加入 `--all` 可用全卡池。拿掉 `--roster` 會優先讀取本機同步的台港澳卡池，沒有同步檔時才用範例卡池。各組基準請分別命名。可用 `--max-rss-mb=8000` 在記憶體取樣超過 8,000 MB 時終止量測。請勿提交私人卡池、快取或量測輸出。

## Edge 操作測試

這組測試由 Playwright CLI 操作真正的 Edge，需有台港澳主資料、歌曲與回放。網站與一般 Node 測試維持零 npm 相依。要跑瀏覽器測試才需另外準備 Edge 與 Playwright CLI。以下使用本次驗證的 Playwright 1.63.0。

在 `deckcalc/` 的第一個終端機執行 `node test/browser-server.js`，看到 `http://127.0.0.1:8776/` 後，在同一目錄的第二個終端機執行以下指令。

```sh
npx playwright@1.63.0 cli -s=deckcalc-ui open about:blank --browser=msedge
npx playwright@1.63.0 cli -s=deckcalc-ui run-code --filename=test/browser-smoke.js --raw
npx playwright@1.63.0 cli -s=deckcalc-ui close
```

成功時會列出分數、比較分差、畫面寬度和試煉回放結果。看到 `Error` 或逾時就檢查錯誤訊息。完成後在第一個終端機按 Ctrl+C 關閉測試伺服器。

- [browser-server.js](../test/browser-server.js) 只監聽本機。啟動時把網頁、腳本、歌曲和已驗證的回放載入記憶體，收到請求時只查已登記的網址。修改程式或更新資料後，請重新啟動測試站。執行 `node test/browser-server.test.js` 可檢查資源範圍和存取限制。
- Edge 的巢狀 Worker 能直接從測試站載入腳本和回放。回放使用 `test/fetch-replay.js` 已合併音符的檔案，測試用 manifest 不再指定額外的譜面來源。
- [browser-smoke.js](../test/browser-smoke.js) 為每次執行建立新的瀏覽器環境。用六張成員卡與六張快照，設定台北時區，將主資料請求導向本機檔案，結束就關閉環境。卡圖是佔位圖，這組檢查不涵蓋下載縮圖或辨識截圖。
- 腳本會實際切換三種模式、重載、比對回放與估分、交換左右隊、編輯及還原卡片、檢查 320～1280px 排版、篩選公開房曲目，以及操作混合試煉。測試時鐘跨過 2026-12-16 和 12-18 的新曲開放時刻。若主資料修正曲目日期，先核對 `100121` 與 `100120` 的開放時間及難度。
- 複製設定檔後重跑公開房，檢查逐曲篩選、排序、選取和試煉條件有無殘留。另讓切換設定檔時的一次主資料請求回傳 HTTP 503，驗證清除舊表單並能重試。其餘瀏覽器錯誤會讓測試失敗。輸出的 `helpers` 為整段流程建立的輔助 Worker 總數。
- 最後在拋棄式副本中，用合成辨識結果檢查「請確認」文字、取消勾選、移除預覽與套用後的清單。成功會列出 `review: "OK"`。辨識演算法與官方圖庫要另用真實截圖檢查，請勿提交私人圖片。

## 手動補查

另外用測試連接埠載入範例卡池，可補查實際縮圖、觸控、深色模式和其他活動。

1. 切換三種搜尋模式，重新整理後確認選項保留。計算期間修改設定，檢查較舊的回覆不會蓋掉新畫面。
2. 比較前兩名再交換兩隊，檢查差值正負、隊長、同角色換卡與快照，點卡片後能返回。
3. 在公開房的預存隊伍依差距排序，檢查完全相同的隊伍只出現一次。切換準度後舊結果要保有原始數字。
4. 匯入指定尚未開放曲目的設定，檢查一般模式選單與送出條件一致。跨過新歌開放、活動結束和舞台換規則後切回分頁，再確認過期提示。自動測試可跑 `node test/schedule.test.js`、`node test/results-ui.test.js` 和 `node test/worker-cache.test.js`。
5. 用窄螢幕和桌面檢查歌曲、長卡名及活動規則。截圖匯入另用真實縮圖檢查辨識結果與低信心提示。

回放的樣本數、候選截斷與遊戲實測範圍請見[驗證與開發紀錄](validation-history.md)。精確模式仍有限制候選數，無法保證全域最佳。
