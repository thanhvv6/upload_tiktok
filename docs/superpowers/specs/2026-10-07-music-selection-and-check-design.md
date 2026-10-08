# Chọn nhạc & Check nhạc — Spec

Spec này mô tả hành vi hiện có (đã implement) để người khác dựng lại giống hệt.
Nguồn sự thật là code; mỗi mục ghi rõ file/hàm tương ứng.

Gồm 3 phần:
1. Danh sách nhạc + con trỏ quay vòng (dữ liệu)
2. Đối chiếu kết quả tìm kiếm (luật khớp)
3. Hai luồng dùng nó: **chọn nhạc khi upload** và **Check nhạc** (tính năng riêng)

---

## 1. Danh sách nhạc

Module thuần, không phụ thuộc DB/browser: `backend/music-list.js` (test: `backend/tests/music-list.test.js`).

### Lưu trữ (bảng `profiles`, SQLite)
| Cột | Kiểu | Ý nghĩa |
|---|---|---|
| `set_music` | INTEGER 0/1 | Bật thì lúc upload mới mở Edit video + chọn nhạc. Migration: thêm cột, hàng cũ đặt = 1 |
| `music_search` | TEXT | Danh sách nhạc, mỗi bài một dòng. Giá trị cũ (một dòng) vẫn đọc ra đúng 1 bài |
| `music_index` | INTEGER DEFAULT 0 | Con trỏ: bài kế tiếp sẽ dùng |
| `use_favorite_music` | INTEGER DEFAULT 0 | 1 = lấy theo vị trí trong tab Favorites thay vì tìm kiếm |

Migration thêm cột chạy khi khởi động server (`ALTER TABLE ... ADD COLUMN` nếu thiếu cột).

### Hàm
- `parseMusicList(text)` — tách theo `/[\n\r|]+/`, trim, bỏ dòng rỗng, giữ thứ tự. Không phải string → `[]`. Dấu `|` để CSV import nhét nhiều bài vào một ô.
- `wrapIndex(count, cursor)` — `count` không hợp lệ/≤0 → 0. `cursor` âm/NaN/rác → coi là 0; ngược lại `floor(cursor) % floor(count)`.
- `pickMusicAt(list, index)` — list rỗng/không phải mảng → `null`; ngược lại `list[wrapIndex(len, index)]`.
- `nextMusicIndex(list, index)` — list rỗng → 0; ngược lại `wrapIndex(len, wrapIndex(len, index) + 1)`. Luôn kéo về trong phạm vi để DB không phình số.

Lý do `wrapIndex` tách riêng: chế độ Favorites chỉ biết **số lượng** mục, không có mảng; hai chế độ phải quay vòng giống nhau để bật/tắt tuỳ chọn không làm nhảy bài.

---

## 2. Luật khớp kết quả tìm kiếm

TikTok trả về nhiều bài trùng tên của ca sĩ khác (VD tìm "Siren's Song - Gilang Galang" thì kết quả thứ 3 là bài cùng tên của Purrple Cat). Không được lấy đại kết quả đầu — đăng nhầm nhạc không rút lại được.

### `normalizeMusicText(text)`
Không phải string → `''`. Ngược lại theo đúng thứ tự:
1. `normalize('NFKC')` — **bắt buộc chạy trước**: gộp dấu tách rời (NFD, macOS dán tên từ Finder), đưa chữ toàn rộng / katakana nửa rộng về dạng thường.
2. `toLowerCase()`
3. thay mọi chuỗi ký tự **không** phải `\p{L}` / `\p{N}` bằng một khoảng trắng (regex cờ `u`; dùng `\p{L}\p{N}` chứ không phải `a-z0-9` để tiếng Việt/Nhật không bị băm)
4. `trim()`

### `musicEntryMatches(entry, title, desc)`
- `wanted` = các từ của `normalize(entry)`; rỗng → `false`.
- `found` = tập các từ của `normalize(title + " " + desc)`.
- Khớp ⇔ **mọi** từ trong `wanted` đều có trong `found` (so từng từ trọn vẹn, không so chuỗi con: "song" không khớp "songbird").
- Từ thừa bên kết quả (thời lượng `04:00`, v.v.) vô hại; luật một chiều nên nhiều bản cắt dài/ngắn của cùng bài đều khớp.

---

## 3. Thao tác trên panel Sounds của TikTok Studio

Tất cả trong `backend/server.js` (Playwright, `chromium.launchPersistentContext(profiles/<name>)`, `headless:false`, proxy theo profile, `injectProfileCookies`).

### Selector (lấy từ DOM thật)
- Nút mở panel: `button[data-button-name="sounds"]:not([disabled])`
- Ô tìm: `input[placeholder="Search sounds"]`, rồi `input[placeholder*="sound" i]`, `input[placeholder*="music" i]`. `findSoundSearchInput`: thử 30 lần, mỗi lần cách 1s, chỉ nhận phần tử visible; không thấy → `null`.
- Mỗi kết quả: `div[role="listitem"][data-item-id]`; tiêu đề `.MusicPanelMusicItem__infoBasicTitle`; mô tả `.MusicPanelMusicItem__infoBasicDesc` (dạng `04:00 · Gilang Galang`). `readSoundItems` trả `[{index,itemId,title,desc}]`.
- Nút thêm: `[data-icon="plus-bold"]` trong item → `closest('button')`.
- Ô mốc bắt đầu: `input.PropSettingInput__input, input[class*="PropSettingInput"]`.
- Tab Favorites: `button[role="tab"], [role="tab"]` có text khớp `/^(favorites?|yêu thích|đã lưu|saved)$/i`.
- Không kết quả: `.MusicPanelSearchResultList__empty`.
- Xoá ô tìm: `[data-icon="x-circle-fill"]`, không có thì focus + triple-click + Backspace.
- Nút Save: `button:has-text("Save"), button:has-text("Lưu"), .save-btn` (+ class băm `jsx-…` chỉ là phụ, sẽ đổi khi TikTok deploy).

### Hằng số
`SOUND_SEARCH_ATTEMPTS=2`, `PROP_INPUT_TIMEOUT=10000`, `PROP_INPUT_ATTEMPTS=2`, `EDITOR_SAVE_TIMEOUT=15000`, `FAVORITES_LOAD_TIMEOUT=15000`.

### `openSoundsSearchPanel(profile, log)` → `{browser, page, searchInput}`
Dùng chung cho Check nhạc và Favorite nhạc (không đăng video thật):
1. Lấy file video đầu tiên (`.mp4 .mov .avi .mkv .webm`) trong `dummy_videos/`; không có → ném lỗi.
2. Mở browser, vào `https://www.tiktok.com/tiktokstudio/upload` (tối đa 3 lần, mỗi lần poll 30s tới khi thấy `input[type=file]` hoặc nút upload).
3. Upload video dummy: thử bấm nút upload bắt `filechooser`; không được thì hiện input file và `setFiles`.
4. Chờ UI upload (≤120s), chờ nút Cancel biến mất (≤20 phút) + 3s, chờ nút Sounds enabled (≤5 phút; thất bại thì thử bấm "Edit video" rồi chờ thêm 60s).
5. Bấm Sounds, tìm ô tìm kiếm, chờ 4s cho UI ổn định.
6. **Mọi lỗi → đóng browser rồi ném lỗi** (chỗ gọi chỉ cần một try/catch/finally).

### `addSoundAtIndex(page, log, index)`
Bấm nút cộng của item thứ `index` (thiếu item/nút → `MusicNotResolvedError`). Chờ 800ms, chờ ô `PropSettingInput` (≤10s). Điền `-50` + Enter, đọc lại `inputValue`, so với `-50` (bỏ khoảng trắng); tối đa 2 lần. Không thấy ô hoặc không điền được → chỉ log WARNING (nhạc bắt đầu từ đầu bài), không dừng lượt.

### `addSoundBySearch(page, log, searchInput, term)` — dùng khi upload
Tối đa 2 lượt. Lượt 2 trở đi xoá ô tìm trước. Mỗi lượt: focus + click, gõ `term` (delay 30ms/ký tự), chờ 2s, Enter, chờ 1s, chờ tới khi có item hoặc `.MusicPanelSearchResultList__empty` (≤30s, hết hạn thì vẫn đọc màn hình), chờ 2s, `readSoundItems`, lấy item **đầu tiên** thoả `musicEntryMatches(term, title, desc)` → `addSoundAtIndex` rồi return. Hết 2 lượt không khớp → `MusicNotResolvedError("No result matches … Saw: <5 kết quả đầu>")`.
Lý do 2 lượt: phân biệt mạng chậm với bài không có thật; **không** nới luật khớp.

### `addSoundFromFavorites(page, log, cursor)` — dùng khi `use_favorite_music=1`
Tìm tab Favorites (không thấy → `MusicNotResolvedError`), click, chờ item xuất hiện (≤15s) + 1s, `readSoundItems` (rỗng → `MusicNotResolvedError`), lấy `wrapIndex(items.length, cursor)`, `addSoundAtIndex`, trả về số mục.

### `MusicNotResolvedError`
Lớp lỗi riêng. Khác các trục trặc lặt vặt của editor (bị nuốt, video vẫn đăng), lỗi này **phải ném ra khỏi `catch` và dừng cả lượt chạy của profile**: video đăng sai/thiếu nhạc không rút lại được, còn lượt dừng thì chạy lại được. Ném khi: danh sách rỗng mà `set_music` bật; không thấy ô tìm; bài không khớp sau 2 lượt; Favorites không có/rỗng; item/nút cộng biến mất; không thấy nút Save; không mở được Sounds. Ngoài ra `isBrowserGone(e)` cũng ném tiếp.

---

## 4. Luồng chọn nhạc khi upload (trong `uploadVideo`)

Với mỗi video, nếu `set_music = 1`:
1. Đầu lượt chạy: **đọc lại từ DB** (không dùng bản chụp `profile`, vì job có thể xếp hàng lâu và danh sách vừa bị sửa) `music_search`, `music_index`, `use_favorite_music`. `musicList = parseMusicList(music_search)`; `musicCursor = max(0, floor(music_index))`, và nếu list không rỗng thì `%= list.length`.
2. Bấm Sounds (lấy nút như §3), đóng popup/onboarding.
3. **Favorites**: `n = addSoundFromFavorites(…, musicCursor)`; `musicCursor = wrapIndex(n, musicCursor+1)`; ghi `music_index`.
4. **Tìm kiếm**: `term = pickMusicAt(musicList, musicCursor)` (null → `MusicNotResolvedError`). **Tăng con trỏ và ghi DB NGAY khi bốc bài**, trước khi tìm — lượt dừng giữa chừng thì lần sau đi tiếp, không phát lại bài cũ. Rồi tìm ô tìm, chờ 4s, `addSoundBySearch`.
5. Chờ 1s, chờ nút Save (≤15s; không có → `MusicNotResolvedError`), click, chờ nút Post hiện lại (≤15s, lỗi thì chỉ log).
6. `set_music = 0` → log và bỏ qua toàn bộ khâu này.

---

## 5. Check nhạc (tính năng riêng)

Mục đích: kiểm tra từng bài trong `list-music.txt` (thư mục gốc repo) có tìm ra đúng bài trên TikTok không, **không** gắn nhạc, **không** đăng. Đóng browser ở cuối là TikTok bỏ bản nháp.

### `checkSoundBySearch(page, log, searchInput, term)` → `{found:true, matchedTitle, matchedDesc}` | `{found:false, lastSeen}`
Giống `addSoundBySearch` (cùng 2 lượt, cùng luật khớp) với 2 khác biệt: (a) **luôn** xoá ô tìm trước khi gõ ở mọi lượt (ô còn từ khoá bài trước); (b) khớp thì trả kết quả, không bấm nút cộng; hết 2 lượt thì trả `found:false` thay vì ném lỗi.

### `runMusicCheck(profile, songs, jobId)`
1. Thêm `profileId` vào `checkingMusicProfiles` (Set), đặt `profiles.status='checking_music'`.
2. `openSoundsSearchPanel`. Phát event `{type:'progress', profileId, done:0, total}`.
3. Lần lượt từng bài (dừng nếu `isAborted(jobId)`): `checkSoundBySearch`, phát `{type:'song', profileId, index, song, found, matchedTitle|null, matchedDesc|null}` rồi `{type:'progress', done:i+1, total}`.
4. Xong → `markProfileDone`; lỗi → `markError(jobId, profileId, message)`.
5. `finally`: bỏ khỏi `checkingMusicProfiles`, đóng browser, `status='idle'`.

Log vào `backend/automation.log` với tiền tố `[<profile>][MUSIC-CHECK]`.

### API (cùng khuôn với `/api/stats/*`; dùng chung hệ job: `createJob`, `pushEvent`, `addClient`, `cancelJob`, `markAllDone`…)
- `POST /api/music-check/start` body `{profileId}`:
  - thiếu id → 400; không có profile → 404
  - 400 nếu profile đang trong `runningProfiles`/`processingProfiles`/`queuedProfileIds` ("Profile đang chạy automation hoặc xử lý video"), `avatarChangingProfiles`, `addingFavoriteMusicProfiles`, hoặc `checkingMusicProfiles`
  - đọc `list-music.txt` → `parseMusicList`; lỗi đọc → 500; rỗng → 400
  - tạo job `createJob([profileId])`, **trả ngay** `{jobId, songs}`, rồi chạy `runMusicCheck` nền và `markAllDone(jobId)` khi xong/lỗi.
- `GET /api/music-check/stream/:jobId` — SSE (`text/event-stream`), 404 nếu không có job; job đã `done`/`cancelled` thì gửi `{type:'all_done'}` rồi đóng; ngược lại đăng ký client, heartbeat `: ping` mỗi 20s, huỷ đăng ký khi đóng kết nối. Event: `song`, `progress`, `error` (`message`), `all_done`.
- `GET /api/music-check/status/:jobId` → `{status}` (fallback polling).
- `DELETE /api/music-check/cancel/:jobId` → `{ok:true}`.

### UI
- `App.jsx`: nút icon `Music` (tooltip "Check nhạc"), `disabled` khi số profile đang tick ≠ 1; `openMusicCheckModal` báo lỗi "Chọn đúng 1 profile để check nhạc." nếu ≠ 1, ngược lại mở modal với `{id, name}`.
- `frontend/src/components/MusicCheckModal.jsx` (props `isOpen, profileId, profileName, onClose`):
  - Mở modal → reset toàn bộ state. Trạng thái: chưa bắt đầu (mô tả + nút "Bắt đầu check"), đang khởi động (spinner), đang chạy, xong.
  - Bấm bắt đầu → `POST /start`; khi trả về, dựng danh sách `songs` với `found:null`, rồi mở `EventSource(stream)`.
  - `song` event cập nhật đúng dòng `index`; `error` → banner; `all_done` → `isDone`, đóng stream.
  - `EventSource.onerror` → đóng, poll `/status` mỗi 3s tới khi `done`/`cancelled` (hoặc !ok) thì `isDone`.
  - Thẻ tổng kết: `đã check/tổng`, `tìm thấy`, `không thấy` (= đã check − tìm thấy). Mỗi dòng: spinner (đang chờ) / ✓ xanh / ✗ đỏ + badge "Không thấy"; dòng khớp hiện thêm `→ "<matchedTitle>" — <matchedDesc>`. Tự cuộn xuống dòng cuối.
  - Xong: banner "Hoàn thành! X/Y bài tìm thấy trên TikTok."
  - Nút footer: "Đóng" khi chưa bắt đầu/đã xong, "Hủy" khi đang chạy; đóng lúc đang chạy → `DELETE /cancel/:jobId`. Unmount thì đóng EventSource.

---

## 6. Test cần có

`backend/tests/music-list.test.js` (node:test) phải phủ:
- `parseMusicList`: 1 dòng; nhiều dòng giữ thứ tự; `|`; bỏ dòng rỗng/trim; không phải string.
- `wrapIndex`/`pickMusicAt`/`nextMusicIndex`: quay vòng, con trỏ lớn hơn độ dài, âm/NaN, list rỗng.
- `normalizeMusicText`: dấu nháy/gạch, tiếng Việt có dấu, NFD vs NFC cho cùng kết quả, `ばら色の朝`, chữ toàn rộng, katakana nửa rộng.
- `musicEntryMatches`: khớp tên+ca sĩ; không khớp bài trùng tên khác ca sĩ; không khớp chuỗi con ("song"/"songbird"); khớp khi kết quả có thời lượng thừa; entry rỗng → false.

Phần Playwright không có unit test (phụ thuộc DOM TikTok); kiểm bằng chạy tay với profile thử + `dummy_videos/`.

## 7. Điều cần lưu ý khi dựng lại
- Không bao giờ mở browser vào thư mục profile thật khi test.
- Selector TikTok (class `MusicPanelMusicItem__*`, `PropSettingInput__*`, hash `jsx-…`) đổi theo bản deploy; mọi chỗ phụ thuộc phải có fallback và **dừng lớn tiếng** (`MusicNotResolvedError`) thay vì lặng lẽ đăng thiếu nhạc.
- Lượt chạy chạy không người trông qua đêm: lỗi thoáng qua phải được retry, lỗi chắc chắn là sai nhạc thì phải dừng.
