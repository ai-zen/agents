import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { formRoutes } from "../trpc/routes/form.js";
import { Forms } from "./registry.js";

export { Forms } from "./registry.js";
export type { AskedForm, FormDeps } from "./registry.js";
export { formAnswerSchema, formFieldSchema, formRequestSchema, formSchemaSchema } from "./types.js";
export type {
  AskInput,
  FormAction,
  FormAnswer,
  FormField,
  FormRequest,
  FormSchema,
} from "./types.js";
export { formRoutes } from "../trpc/routes/form.js";

/** 表单：`app.forms` 与 `form.*` 路由。 */
export class FormPlugin implements Plugin {
  readonly id = "form";

  install(app: App): void {
    app.forms = new Forms(app);

    app.routes.push(formRoutes);
  }

  uninstall(app: App): void {
    app.forms = undefined;
  }
}
