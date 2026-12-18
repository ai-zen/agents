/**
 * 端点 / 文本模型 / 图片模型这三份实体在库里的行（`TRD.md` §18.6）。
 *
 * 一行就是**一份 `config.json` 里那一整条的原样**：写进去什么就原样交回什么。不在这一处把那几十格抄成
 * 类型 —— 它们已经有一份解析过的形状（`config/Config.ts` 的 `ConfigEndpoint` / `ConfigModel` /
 * `ConfigImageModel`，运行期那几处读的是它），而库里要留的是「原样一条」：`primary`、`description`、
 * `defaultParams` 这些运行期不解析的格也在里头（旧版它们就住在同一份文件里）。
 *
 * 库里**只放用户自建的那几条**（还有用户改过出厂那一条之后落的覆盖行）：出厂那几条在库里没有行，它们
 * 住在代码里（`packages/sdk/src/factory/` 的清单，按 §12 只能在构造时注入）。列表读口把两份合成一份。
 */

/** 端点那一行：`id` 唯一；`name` / `apiKey` / `baseUrl` 那些格原样带着 */
export interface EndpointRow {
  readonly id: string;
  readonly [key: string]: unknown;
}

/** 文本模型那一行：`id` 唯一，`endpointId` 指着端点那一行 */
export interface ModelRow {
  readonly id: string;
  readonly [key: string]: unknown;
}

/** 图片模型那一行：`id` 唯一，`endpointId` 指着端点那一行 */
export interface ImageModelRow {
  readonly id: string;
  readonly [key: string]: unknown;
}
