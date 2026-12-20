import { builtinControllerNames } from "../server/builtinControllers.js";
import type { Controller } from "./controller.js";
import type { RecordUndo } from "./scope.js";

export class Controllers {
  private readonly controllers: Controller[] = [];

  constructor(private readonly record?: RecordUndo) {}

  register(controller: Controller): void {
    for (const name of Object.keys(controller)) {
      // 撞名在登记这一刻抛，不等 listen 时 app.start() 已经跑完。
      if (builtinControllerNames.has(name)) {
        throw new Error(`控制器名重了：${name}（内置控制器已经有这个名字，插件登记的不许顶掉它）`);
      }
      if (this.controllers.some((one) => Object.hasOwn(one, name))) {
        throw new Error(`控制器名重了：${name}（已经有别的插件登记过这个名字）`);
      }
    }
    this.controllers.push(controller);
    this.record?.(() => {
      const at = this.controllers.lastIndexOf(controller);
      if (at < 0) return;
      this.controllers.splice(at, 1);
    });
  }

  list(): readonly Controller[] {
    return [...this.controllers];
  }
}
