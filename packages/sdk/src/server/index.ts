/**
 * `@ai-zen/agents-sdk/server` 的入口。
 *
 * 只导出接线层：把宿主的过程表挂到一条 WebSocket 上（含失败帧那六格），以及发现文件的读写。业务不从
 * 这里出去 —— 用 `@ai-zen/agents-sdk` 的包根。
 *
 * 为什么单开一个子路径而不并进包根：包根是给业务域用的（根、会话、工作区、模型…），这一层要拖进
 * `@trpc/server` 与 `ws` 两个运行期依赖；只要业务的那一侧（例如一个进程内跑的调用方）不该为了拿一个
 * 域类型把一条 WebSocket 服务也装上。
 */
export {
  createHostApiRouter,
  listen,
  type ConnectionContext,
  type Handler,
  type HostApiContext,
  type HostApiRouter,
  type HostApiRouterOptions,
  type Listening,
  type ListenOptions,
} from "./trpc.js";
export {
  clearHostFile,
  isProcessAlive,
  readHostFile,
  writeHostFile,
  type HostFileInfo,
} from "./HostFile.js";
