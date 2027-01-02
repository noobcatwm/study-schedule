// 版本號只改這一個地方：網頁（進階工具底部顯示）與 sw.js（離線快取名稱）都從這裡讀。
// [AI-AGENT-RELEASE-SYNC] 改 APP_VERSION 時，必須同步在 js/release-info.js 最上面新增同版本的一筆更新紀錄；
// scripts/build.mjs 會驗證兩者是否一致，沒有同步會讓建置失敗。不要只改版本號。
const APP_VERSION = "v1.5.1";
