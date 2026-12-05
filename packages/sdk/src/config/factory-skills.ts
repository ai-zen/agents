/** 交接 Skill 的 id（目录名 = frontmatter name）：`<某个 skills 目录>/handoff/SKILL.md` */
export const HANDOFF_SKILL_ID = "handoff";

/**
 * 交接文档模板：配置里没给 `skillDirs`、或那个目录里读不到 `handoff` 技能时用它。
 *
 * 它是唯一的一份模板 —— 出厂不再随版本释放 SKILL.md。
 */
export const FALLBACK_HANDOFF_TEMPLATE = [
  "# Handoff Document",
  "",
  "Stop work immediately: implement no further features, do not continue unfinished tasks, and do not ask the user questions.",
  "Your only task is: verify the actual current state → write the handoff document to the path given by the handoff parameters.",
  "",
  "## 💬 Conversation Breakpoint",
  "## 🎯 Task Goal",
  "## 📊 Current State",
  "## ✅ Completed",
  "## 📋 Not Completed",
  "## 🧠 Key Decisions",
  "## ⚠️ Constraints and Preferences",
  "## 📁 File Index",
  "## 🔔 First Step for the Next Agent",
  "",
  'For anything you cannot verify, write "⚠️ Unverified"; speculation is forbidden.',
].join("\n");
