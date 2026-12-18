/**
 * 扫盘闸那两条判据（`verdict.ts` 的 `scanVerdictOf`）：判的是「这条命令放不放行、拒的话那句说什么」。
 *
 * 四组：A 扫全盘（拒不认的、放过具体的）、B 递归扫描没排除 `node_modules`（拒不认的、放过六种排除
 * 写法）、`ALLOW_NODE_MODULES` 那个标记（它开的是 B 那一扇门，全盘扫描它不开）、以及那三句拒的
 * 正文（扫的是什么、为什么不许、照这个怎么改都要在句子里）。
 *
 * 这一份只调那个纯函数：它不读盘、不问根，入参就是工具名 + 参数 + 基准目录三样。
 */
import { describe, expect, it } from "vitest";

import { ALLOW_NODE_MODULES, scanVerdictOf } from "./verdict.js";

/** 本会话目录：一棵普通项目树的路径，上面那几层正好当「祖先目录」的样本 */
const CWD = "/home/ubuntu/projects/ai-zen/agents";

/** 一条 `exec` 命令的判决（`exec` / `async_exec` / `spawn` 三把工具走的是同一处判据） */
function verdictOf(command: string, name = "exec"): string | undefined {
  return scanVerdictOf(name, { command }, CWD);
}

/** 这一条命令被拒了（交回一句非空的理由） */
function refused(command: string, name = "exec"): string {
  const verdict = verdictOf(command, name);
  if (verdict === undefined) throw new Error(`本该拒的命令放行了：${command}`);
  return verdict;
}

/** 这一条命令放行 */
function allowed(command: string, name = "exec"): void {
  expect(verdictOf(command, name)).toBeUndefined();
}

describe("A 扫全盘 / 系统目录：拒", () => {
  it("根、用户主目录、本会话目录的祖先、系统目录，各拒一条", () => {
    // 根
    expect(refused("find / -name foo")).toContain("whole-disk scan is not allowed");
    // 用户主目录那一格（`du -sh ~` 是模型第一反应）
    expect(refused("du -sh ~")).toContain("whole-disk scan is not allowed");
    // 本会话目录的祖先：往上走一层就已经不是「自己的目录」了
    expect(refused("grep -r x /home")).toContain("whole-disk scan is not allowed");
    expect(refused("find /home/ubuntu/projects -name foo")).toContain("whole-disk scan");
    // `..` 一路往上也是祖先（相对路径按本会话那一格解析）
    expect(refused("find ../.. -name foo")).toContain("whole-disk scan is not allowed");
    // 系统目录
    expect(refused("ls -R /usr")).toContain("whole-disk scan is not allowed");
    expect(refused("du -sh /var")).toContain("whole-disk scan");
  });

  it("不给目标就是 `.`：那不是全盘，所以 `find` 挨的是 B 那一档", () => {
    expect(refused("find -name foo")).toContain("does not exclude node_modules");
  });

  it("不分段放过：`ls . && find /` 的第二段照样中招", () => {
    expect(refused("ls . && find / -name foo")).toContain("whole-disk scan");
    expect(refused("echo hi; du -sh /etc")).toContain("whole-disk scan");
    // 换行也是分隔符（模型爱写多行命令）
    expect(refused("echo hi\ndu -sh /var")).toContain("whole-disk scan");
  });

  it("`cd` 改掉后面的基准：`cd / && find . -name foo` 里的 `.` 就是根", () => {
    expect(refused("cd / && find . -name foo")).toContain("whole-disk scan");
    // 走进本会话目录之下的一层之后，相对路径就落回那个目录里 —— 放行
    allowed(
      "cd /home/ubuntu/projects/ai-zen/agents/packages && grep -r --exclude-dir=node_modules x .",
    );
  });
});

describe("A 放行：本会话目录之下的、与会话目录之外具体的", () => {
  it("本会话目录下面任何相对路径", () => {
    allowed("grep -r --exclude-dir=node_modules x .");
    allowed("grep -r --exclude-dir=node_modules x ./packages");
    allowed("find . -name node_modules -prune -o -name '*.ts' -print");
    allowed("du -sh --exclude=node_modules .");
  });

  it("本会话目录之外**具体的**目录不是全盘（`/tmp/xxx`、兄弟项目）", () => {
    allowed("grep -r --exclude-dir=node_modules x /tmp/scratch-1234");
    allowed("du -sh --exclude=node_modules /tmp/scratch-1234");
    // 兄弟项目：它与本会话目录互不为祖先
    allowed("grep -r --exclude-dir=node_modules x /home/ubuntu/projects/ai-zen/cli/src");
    // 系统目录底下一个具体的子路径也不是扫全盘（`/usr` 自己才中招）
    allowed("ls /usr/share/doc");
  });

  it("不递归的写法只挨 A、不挨 B", () => {
    allowed("grep -l foo *.ts");
    allowed("ls");
    allowed("find . -maxdepth 1 -name foo");
    allowed("find . -maxdepth 1 -name node_modules");
  });

  it("不是扫描动词的照旧过去（`cat` / `npm` / `ls` 不带 `-R` 这些）", () => {
    allowed("cat package.json");
    allowed("npm test");
    allowed("ls -la");
    // `du` 是递归那一档，对单个文件也一样要那份排除写法 —— 判据不看目标是不是目录（那要读盘）
    expect(refused("du -sh package.json")).toContain("du --exclude=node_modules");
  });
});

describe("B 递归扫描没排除 node_modules：拒", () => {
  it("六个动词各拒一条", () => {
    expect(refused("grep -r x .")).toContain("does not exclude node_modules");
    expect(refused("grep -R x .")).toContain("does not exclude node_modules");
    expect(refused("find . -name '*.ts'")).toContain("does not exclude node_modules");
    expect(refused("du -sh .")).toContain("does not exclude node_modules");
    expect(refused("ls -R")).toContain("does not exclude node_modules");
    expect(refused("tree")).toContain("does not exclude node_modules");
    expect(refused("fd foo")).toContain("does not exclude node_modules");
  });

  it("`grep -r node_modules .` 是**扫**这个名字（不是排除它），照拒", () => {
    expect(refused("grep -r node_modules .")).toContain("does not exclude node_modules");
  });

  it("`-name node_modules` 一个词不顶用：那是「要找的名字」，不是排除", () => {
    expect(refused("find . -name node_modules")).toContain("does not exclude node_modules");
  });

  it("`rg` 开默认排除的那一档放行，关掉忽略规则的三种拒", () => {
    allowed("rg foo");
    expect(refused("rg -uu foo")).toContain("does not exclude node_modules");
    expect(refused("rg --no-ignore foo")).toContain("does not exclude node_modules");
    expect(refused("rg -u foo")).toContain("does not exclude node_modules");
  });
});

describe("B 放行：六种排除写法各一条", () => {
  it("grep / find / du / ls / tree / fd 的排除写法", () => {
    allowed("grep -r --exclude-dir=node_modules x .");
    // 括号里写几个（模型常这么写）
    allowed("grep -r --exclude-dir={node_modules,.git} x .");
    allowed("find . -name node_modules -prune -o -name '*.ts' -print");
    allowed("find . -not -path '*/node_modules/*' -name '*.ts'");
    allowed("du -sh --exclude=node_modules .");
    allowed("ls -R --ignore=node_modules");
    allowed("tree -I node_modules");
    allowed("fd --exclude node_modules foo");
  });
});

describe(`逃生窗口 ${ALLOW_NODE_MODULES}`, () => {
  it("写在命令里就放行：环境变量前缀与注释两种写法都认", () => {
    allowed(`${ALLOW_NODE_MODULES}=1 grep -r x .`);
    allowed(`grep -r x .  # ${ALLOW_NODE_MODULES}`);
    allowed(`find . -name '*.ts' # ${ALLOW_NODE_MODULES}`);
  });

  it("它开的是 B 那一扇门：带着标记扫全盘照样拒", () => {
    expect(refused(`${ALLOW_NODE_MODULES}=1 grep -r x /`)).toContain("whole-disk scan");
    expect(refused(`find / -name foo # ${ALLOW_NODE_MODULES}`)).toContain("whole-disk scan");
    expect(refused(`${ALLOW_NODE_MODULES}=1 du -sh ~`)).toContain("whole-disk scan");
  });
});

describe("解析不出来的：拒，并让它把话说清", () => {
  it("命令里有 `$` 或反引号的扫描段照样拒", () => {
    expect(refused("grep -r x $TARGET")).toContain("cannot be checked");
    expect(refused("du -sh `pwd`")).toContain("cannot be checked");
    expect(refused("find $(dirname x) -name foo")).toContain("cannot be checked");
  });

  it("`cd` 自己看不出要走到哪儿时，后面那些相对路径也拒", () => {
    expect(refused("cd $WORK && find . -name foo")).toContain("cannot be checked");
    expect(refused("cd && find . -name foo")).toContain("cannot be checked");
  });

  it("不是扫描动词那几段里有 `$` 不算（`echo $HOME` 照走）", () => {
    allowed("echo $HOME");
    allowed("cat $FILE");
  });
});

describe("那三句拒的正文", () => {
  it("A 那句：扫的是什么、为什么（磁盘与内存）、怎么办三样都在", () => {
    const sentence = refused("find / -name foo");
    expect(sentence).toContain('"find / -name foo"');
    expect(sentence).toContain("the root of the filesystem");
    expect(sentence).toContain("2 cores, 1.9 GB of memory");
    expect(sentence).toContain("Name a path inside this session's directory");
  });

  it("B 那句：缺了什么、六种改法、逃生标记的写法都在句子里", () => {
    const sentence = refused("grep -r x .");
    expect(sentence).toContain("does not exclude node_modules");
    expect(sentence).toContain("grep -r --exclude-dir=node_modules");
    expect(sentence).toContain("find … -name node_modules -prune");
    expect(sentence).toContain("du --exclude=node_modules");
    expect(sentence).toContain("ls -R --ignore=node_modules");
    expect(sentence).toContain("tree -I node_modules");
    expect(sentence).toContain("fd --exclude node_modules");
    // 逃生窗口的写法写着（模型看得见才知道怎么过）
    expect(sentence).toContain(ALLOW_NODE_MODULES);
    expect(sentence).toContain(`${ALLOW_NODE_MODULES}=1 grep -r`);
    // 窄写法也教了（要读某个包就指到那一个）
    expect(sentence).toContain("node_modules/<package>");
  });

  it("看不出目标那句：说清是变量/命令替换，并且两样改法都写出来", () => {
    const sentence = refused("grep -r x $TARGET");
    expect(sentence).toContain("variable or command substitution");
    expect(sentence).toContain("--exclude-dir=node_modules");
    expect(sentence).toContain(ALLOW_NODE_MODULES);
  });
});

describe("单文件工具与别的参数形状", () => {
  it("`read` / `inspect_file` / `write` 这些工具的参数不参与判决", () => {
    expect(scanVerdictOf("read", { path: "/etc/passwd" }, CWD)).toBeUndefined();
    expect(scanVerdictOf("inspect_file", { path: "/" }, CWD)).toBeUndefined();
    expect(scanVerdictOf("write", { path: "/tmp/x", content: "find /" }, CWD)).toBeUndefined();
  });

  it("`async_exec` 与 `spawn` 走同一处判据", () => {
    expect(refused("grep -r x .", "async_exec")).toContain("does not exclude node_modules");
    expect(refused("find / -name foo", "spawn")).toContain("whole-disk scan");
  });

  it("参数里没有可读的 command 就放行（那一句由工具自己回）", () => {
    expect(scanVerdictOf("exec", {}, CWD)).toBeUndefined();
    expect(scanVerdictOf("exec", { command: 42 }, CWD)).toBeUndefined();
    expect(scanVerdictOf("exec", undefined, CWD)).toBeUndefined();
  });
});
