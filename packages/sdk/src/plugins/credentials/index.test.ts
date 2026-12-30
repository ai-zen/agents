import { afterEach, describe, expect, it } from "vitest";

import { testbed, type McpTestbed } from "../../../test/bed.js";

const opened: McpTestbed[] = [];

afterEach(async () => {
  for (const bed of opened.splice(0)) {
    await bed.app.stop();
    await bed.dispose();
  }
});

describe("CredentialsPlugin：`app.credentials` 归它", () => {
  it("预装默认就在：令牌造得出、验得过；卸载之后服务不在", async () => {
    const bed = await testbed("agents-credentials-plugin-");
    opened.push(bed);

    const credentials = bed.app.credentials;
    const { credential, token } = await credentials.create("test");
    expect((await credentials.verify(token))?.id).toBe(credential.id);

    await bed.app.unuse("credentials");

    expect(bed.app.hasService("credentials")).toBe(false);
  }, 30_000);

  it('`without: ["credentials"]`：hasService 说不在、app.credentials 是 undefined', async () => {
    const bed = await testbed("agents-credentials-plugin-", { without: ["credentials"] });
    opened.push(bed);

    expect(bed.app.hasService("credentials")).toBe(false);
    expect(bed.app.credentials).toBeUndefined();
  }, 30_000);
});
