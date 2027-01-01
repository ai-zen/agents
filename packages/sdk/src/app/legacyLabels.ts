// 旧会话已经把这些中文 source label 写进了历史：读取侧按这张表认回现在的英文标签。
export const LEGACY_SOURCE_LABELS: Readonly<Record<string, string>> = {
  记忆: "memory",
  会话标识: "session id",
  助手定义: "agent definition",
  工具变更: "tools changed",
  定时任务: "scheduled task",
  存档: "archive",
  客户端提示词: "client prompt",
};

export function canonicalSourceLabel(label: string): string {
  return LEGACY_SOURCE_LABELS[label] ?? label;
}
