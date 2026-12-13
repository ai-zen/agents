/**
 * 宿主的入口：这一台跑哪个数据根、听哪个端口、装哪些过程 —— 产品决定全在这几行。
 *
 * 子命令、数据根与端口的解析、信号、收尾、升级、出网、ACP 都在 SDK 里（`@ai-zen/agents-sdk/host` 的
 * `runHostCli`）。这一份只回答一件 SDK 说不出来的事：这一台的根怎么装配 —— 哪一份库、哪一份字节、
 * 哪一份配置、没有配置时用哪个模型。
 *
 * 这里会出什么错：把子命令或收尾也搬回来，就又有两处各自解释「Ctrl-C 该做什么」；搬空之后这个包只剩
 * `package.json` 与 `rolldown.config.mjs`（打成一个文件、`tsc` 只出声明）。
 */
import { App, ChatCompletionsModel, FileBlobs, SqliteStore } from "@ai-zen/agents-sdk";
import { configFileAt, runHostCli } from "@ai-zen/agents-sdk/host";

/**
 * 这一台用的模型：地址与钥匙从环境变量读，两样都在才有模型。
 * 只在数据根里那份配置一个键都没有时兜底：那种宿主没有 `models` 可解析，环境变量是唯一还知道
 * 该连哪儿的东西。有配置时走配置里的三级解析，这一台不参与。
 * 这里会出什么错：只给了一半就当模型可用，请求会打到空地址上，失败句子说的是「连接被拒」，
 * 与真正的原因（端点没配）隔了一层。
 */
function modelFromEnv(): ChatCompletionsModel | undefined {
  const baseUrl = process.env.FAKE_LLM_URL;
  const apiKey = process.env.FAKE_LLM_KEY;
  if (baseUrl === undefined || baseUrl === "" || apiKey === undefined) return undefined;
  return new ChatCompletionsModel({
    // 这一台没有配置里的那条模型：`id` 与出网名是同一个字符串（凭证归属只在这一台自己身上用得着）。
    // 有配置的宿主走 `resolveModel`，那里两格分开交（`id` 是配置 id、`wireName` 是 `modelName`）
    id: "fake-model",
    wireName: "fake-model",
    declaration: { input: ["text"], tools: false },
    baseUrl,
    apiKey,
  });
}

process.exitCode = await runHostCli(process.argv.slice(2), {
  /**
   * 装配根。行落在数据根下那份库上：宿主重启之后会话与项目还在原处；字节落在数据根下的 `assets/`：
   * 一份字节一份文件，文件名就是它的内容摘要 —— 重启之后素材本身也还在。
   * `closeStore` 与库一起交回去：收尾第 ⑤ 步关的必须是这里开的那个库。
   */
  assemble: ({ paths, versions }) => {
    const store = new SqliteStore(paths.databaseFile);
    return {
      app: new App({
        store,
        blobs: new FileBlobs(paths.blobDir),
        config: configFileAt(paths.configFile),
        paths,
        versions,
        model: modelFromEnv(),
      }),
      closeStore: () => store.close(),
    };
  },
});
