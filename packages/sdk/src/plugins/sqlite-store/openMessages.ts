// 打开数据库时可能要用到的几条提示：主线程先用自己的 translator 把它们翻好，
// 再交给 worker（worker 里没有 translator，也不能跨线程传函数）。
export const OPEN_MESSAGE_TEXTS = [
  "「{file}」中的数据库不是当前版本：其 user_version 为 {found}，当前版本为 {wanted}。请移走该文件（或将 user_version 改回 {wanted}）后重试——当前版本不会读取它，也不会自动替换。",
  "「{file}」无法读取数据库结构版本：{why}。该文件保持不变（不归档，也不创建空库）—— 请先确认其来源，再决定如何处理。",
  "无法迁移「{file}」中的旧数据库（schema_version {version} → {wanted}）：{why}；已将其归档为「{archived}」，并新建了一个空库",
  "无法使用「{file}」：它的数据库结构版本为 {version}，不是 {wanted}；已将其归档为「{archived}」，并新建了一个空库",
] as const;
