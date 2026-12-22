import { afterEach, describe, expect, it } from "vitest";

import { serviceOf } from "../../app/App.js";
import { HostError } from "../../app/errors.js";
import { testbed, type McpTestbed } from "../../../test/bed.js";
import { CredentialsPlugin } from "./index.js";

const opened: McpTestbed[] = [];

afterEach(async () => {
  for (const bed of opened.splice(0)) {
    await bed.app.stop();
    await bed.dispose();
  }
});

function failureOf(run: () => unknown): HostError {
  try {
    run();
  } catch (cause) {
    if (cause instanceof HostError) return cause;
    throw cause;
  }
  throw new Error("这一次调用本该失败");
}

describe("CredentialsPlugin：`app.credentials` 归它", () => {
  it("装上：令牌造得出、验得过；卸载之后服务不在", async () => {
    const bed = await testbed("agents-credentials-plugin-", { start: false });
    opened.push(bed);
    bed.app.use(new CredentialsPlugin());
    await bed.app.start();

    const credentials = serviceOf(bed.app, "credentials");
    const { credential, token } = credentials.create("test");
    expect(credentials.verify(token)?.id).toBe(credential.id);

    await bed.app.unuse("credentials");

    expect(bed.app.credentials).toBeUndefined();
  }, 30_000);

  it("不装：`app.credentials` 不在，serviceOf 报 unsupported / credentials-missing", async () => {
    const bed = await testbed("agents-credentials-plugin-");
    opened.push(bed);

    expect(bed.app.credentials).toBeUndefined();

    const failure = failureOf(() => serviceOf(bed.app, "credentials"));
    expect(failure.code).toBe("credentials-missing");
    expect(failure.category).toBe("unsupported");
  }, 30_000);
});
