import type { App } from "./App.js";
import type { ServiceName } from "./services.js";

export interface Plugin {
  readonly id: string;

  readonly requires?: readonly string[];

  /** 安装时要用的服务：对应的插件还没装上，就先搁着等下一颗装完再试。 */
  readonly needs?: readonly ServiceName[];
  install(app: App): void | Promise<void>;
  uninstall?(app: App): void | Promise<void>;
}
