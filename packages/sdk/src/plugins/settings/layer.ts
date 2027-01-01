import { describe, reportUnknownKeys } from "../../app/document.js";
import { HostError } from "../../app/errors.js";
import type { Log } from "../../app/ports.js";
import { passThrough, type Translator } from "../../app/translator/index.js";
import { SETTINGS_LEGACY_KEYS } from "../../app/legacy.js";
import {
  memberOf,
  parseJsonc,
  withMemberAdded,
  withMemberKeyRenamed,
  withMemberRemoved,
  withValueIn,
  type JsoncNode,
} from "./jsonc.js";
import type { SettingEntry, SettingsFile } from "./types.js";
import { accepts, requirementOf } from "./validate.js";

export class Layer {
  readonly overrides = new Map<string, unknown>();

  private text = "";

  private tree: JsoncNode | undefined;

  private trouble: string | undefined;

  private unknownWarned: ReadonlySet<string> = new Set();

  private unknown: readonly string[] = [];

  private badWarned: ReadonlyMap<string, string> = new Map();

  private troubleSaid = "";

  constructor(
    private readonly file: SettingsFile,
    readonly where: string,
    private readonly entries: ReadonlyMap<string, SettingEntry>,
    private readonly log: Log,
    private readonly t: Translator = passThrough,
    readonly cwd?: string,
  ) {}

  get broken(): string | undefined {
    return this.trouble;
  }

  async load(): Promise<void> {
    let text: string;
    try {
      text = await this.file.read();
    } catch (cause) {
      this.markBroken(
        this.t("无法读取「{file}」：{why}", { file: this.where, why: describe(cause) }),
      );
      return;
    }
    this.text = text;

    if (text.trim() === "") {
      this.tree = undefined;
      this.trouble = undefined;
      this.troubleSaid = "";
      this.overrides.clear();
      this.unknown = [];
      return;
    }

    const parsed = parseJsonc(text);
    if (!parsed.ok) {
      const { source, params, line, column } = parsed.error;
      this.markBroken(
        this.t("无法读取「{file}」：{why}（第 {line} 行、第 {column} 列）", {
          file: this.where,
          why: this.t(source, params),
          line,
          column,
        }),
      );
      return;
    }
    if (parsed.root.kind !== "object") {
      this.markBroken(
        this.t("无法读取「{file}」：该文档是 {kind}，不是 JSON 对象", {
          file: this.where,
          kind: parsed.root.kind,
        }),
      );
      return;
    }

    const tree = await this.migrateLegacyKeys(parsed.root);
    this.tree = tree;
    this.trouble = undefined;
    this.troubleSaid = "";
    this.apply(tree);
  }

  private async migrateLegacyKeys(root: JsoncNode): Promise<JsoncNode> {
    let text = this.text;
    let tree = root;
    let changed = false;

    for (const [legacy, current] of Object.entries(SETTINGS_LEGACY_KEYS)) {
      const oldMember = memberOf(tree, legacy);
      if (oldMember === undefined) continue;
      const next = memberOf(tree, current);
      text =
        next === undefined
          ? withMemberKeyRenamed(text, oldMember, current)
          : withMemberRemoved(text, oldMember);
      changed = true;
      const reparsed = parseJsonc(text);
      if (!reparsed.ok) return root;
      tree = reparsed.root;
    }

    if (!changed) return root;
    this.text = text;
    try {
      await this.file.write(text);
    } catch (cause) {
      this.log.warn(
        this.t("无法写回迁移后的设置文件「{file}」：{why}", {
          file: this.where,
          why: describe(cause),
        }),
      );
    }
    return tree;
  }

  async store(key: string, value: unknown): Promise<void> {
    if (this.trouble !== undefined) {
      throw new HostError(
        "config-unreadable",
        this.t("未写入任何内容：{why}", { why: this.t(this.trouble) }),
      );
    }

    const member = this.tree === undefined ? undefined : memberOf(this.tree, key);
    let next: string;
    if (value === undefined) {
      if (member === undefined) return;
      next = withMemberRemoved(this.text, member);
    } else if (member !== undefined) {
      next = withValueIn(this.text, member, value);
    } else if (this.tree === undefined) {
      next = `{\n  ${JSON.stringify(key)}: ${JSON.stringify(value)}\n}\n`;
    } else {
      next = withMemberAdded(this.text, this.tree, key, value);
    }

    if (next === this.text) return;
    await this.file.write(next);
    await this.load();
  }

  reapply(): void {
    if (this.tree !== undefined) this.apply(this.tree);
  }

  reportUnknowns(): void {
    this.unknownWarned = reportUnknownKeys(
      this.unknown,
      this.unknownWarned,
      (key) => key,
      (key) =>
        this.log.warn(
          this.t("无法读取「{file}」的 {key}：是未知字段，已忽略", { file: this.where, key }),
        ),
    );
  }

  private markBroken(why: string): void {
    this.tree = undefined;
    this.trouble = why;
    this.overrides.clear();
    this.unknown = [];

    if (this.troubleSaid !== why) {
      this.troubleSaid = why;
      this.log.error(why);
    }
  }

  private apply(root: JsoncNode): void {
    this.overrides.clear();
    const unknown: string[] = [];

    for (const member of root.members) {
      const entry = this.entries.get(member.key);
      if (entry === undefined) {
        unknown.push(member.key);
        continue;
      }
      const value = member.value.value;
      if (accepts(entry, value)) {
        this.overrides.set(member.key, value);
        continue;
      }
      this.reportBad(entry, member.value);
    }

    this.unknown = unknown;
  }

  private reportBad(entry: SettingEntry, value: JsoncNode): void {
    const raw = this.text.slice(value.start, value.end);
    if (this.badWarned.get(entry.key) === raw) return;
    this.badWarned = new Map(this.badWarned).set(entry.key, raw);
    this.log.warn(
      this.t(
        "无法使用「{file}」中的 {key}：该设置项{requirement}，改为使用其默认值（写入的是 {raw}）",
        {
          file: this.where,
          key: entry.key,
          requirement: requirementOf(entry, this.t),
          raw,
        },
      ),
    );
  }
}
