// 打开数据库时可能要用到的几条提示：主线程先用自己的 translator 把它们翻好，
// 再交给 worker（worker 里没有 translator，也不能跨线程传函数）。
export const OPEN_MESSAGE_TEXTS = [
  'The database in "{file}" is not this version\'s: its user_version is {found} while this version wants {wanted}. Move that file away (or set user_version back to {wanted}) and try again — this version will neither read it nor replace it automatically.',
  'Could not read the schema version of "{file}": {why}. The file is left untouched (neither archived nor replaced with an empty database) — confirm where it came from before deciding what to do with it.',
  'Could not migrate the old database in "{file}" (schema_version {version} → {wanted}): {why}; it was archived to "{archived}" and a new empty database was created',
  'Cannot use "{file}": database schema version {version} is not {wanted}; archived as "{archived}" and created an empty one',
] as const;
