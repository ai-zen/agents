/** 工具拿到的路径：相对路径按这一次调用所在的项目目录解析，绝对路径原样。 */
import { isAbsolute, join } from "node:path";

/**
 * 基目录不能是 `process.cwd()`：一台宿主同时开着好几个项目，那样会让模型读到别人目录里的文件。
 * 别的工具都不碰这一格。
 */
export function resolveIn(cwd: string, path: string): string {
  return isAbsolute(path) ? path : join(cwd, path);
}
