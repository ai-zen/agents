import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { builtinSource } from "./BuiltinSource.js";

export class BuiltinToolsPlugin implements Plugin {
  readonly id = "builtin-tools";

  install(app: App): void {
    app.sources.register(builtinSource(app));
    const started = new Map<string, number>();
    app.pipeline("toolStart", async (ctx, next) => {
      const id = ctx.tool_call?.tool_call?.id;
      if (id !== undefined) started.set(id, app.clock.now());
      return await next();
    });
    app.pipeline("toolEnd", async (ctx, next) => {
      const call = ctx.tool_call?.tool_call;
      const id = call?.id;
      const at = id === undefined ? undefined : started.get(id);
      if (id !== undefined) started.delete(id);
      if (at !== undefined) {
        const took = app.clock.now() - at;
        if (took >= 1_000) {
          app.log.info(
            app.translator.t("工具「{name}」耗时 {ms} ms", {
              name: call?.function?.name ?? "",
              ms: took,
            }),
          );
        }
      }
      return await next();
    });
  }
}
