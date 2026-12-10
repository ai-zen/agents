/** 宿主的公开出口：线上服务、路由器、数据根与它的固定位置。 */
export { buildRouter } from "./api/router.js";
export type { Handler } from "./api/router.js";
export { serveHost } from "./api/server.js";
export type { ServingHost } from "./api/server.js";
export { pathsFor, resolveDataRoot } from "./paths.js";
