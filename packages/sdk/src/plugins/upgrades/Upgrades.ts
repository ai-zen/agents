import { describe as describeFailure } from "../../app/document.js";
import type { App } from "../../app/App.js";
import { clearVersionPin, readVersionPin, writeVersionPin } from "./versionPin.js";
import { HostError } from "../../app/errors.js";
import type { Translator } from "../../app/translator/index.js";

export const UPGRADE_EXIT_CODE = 75;

export const HOST_PACKAGE = "@ai-zen/agents-host";

const REGISTRY = `https://registry.npmjs.org/${HOST_PACKAGE}`;

const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

export interface UpgradesDeps {
  readonly versionPinFile: string;

  readonly installedVersion: () => string;

  readonly requestExit: (code: number) => void;

  readonly registryHas: (version: string) => Promise<boolean>;

  readonly translator: Translator;
}

export class Upgrades {
  private upgrading?: string;

  constructor(private readonly deps: UpgradesDeps) {}

  private get t(): Translator {
    return this.deps.translator;
  }

  start(): void {
    const pin = readVersionPin(this.deps.versionPinFile);
    if (pin?.version === this.deps.installedVersion()) clearVersionPin(this.deps.versionPinFile);
  }

  close(): void {
    if (this.upgrading === undefined) clearVersionPin(this.deps.versionPinFile);
  }

  async upgrade(version: string): Promise<{ version: string; restarting: true }> {
    if (!VERSION.test(version)) {
      throw new HostError(
        "version-invalid",
        this.t(
          '"{version}" is not a valid concrete version: the client chooses versions, and the host accepts explicit version numbers only',
          {
            version,
          },
        ),
        { version },
      );
    }

    const installed = this.deps.installedVersion() === version;
    const available = installed ? true : await this.deps.registryHas(version);

    if (!available) {
      throw new HostError(
        "version-not-available",
        this.t(
          'Cannot upgrade to "{version}": the registry has no such version, and neither does the disk',
          { version },
        ),
        { version },
      );
    }

    writeVersionPin(this.deps.versionPinFile, {
      version,
      requestedAt: new Date().toISOString(),
    });

    this.upgrading ??= version;

    this.deps.requestExit(UPGRADE_EXIT_CODE);

    return { version, restarting: true };
  }
}

export async function registryHasVersion(
  version: string,
  app: Pick<App, "fetch" | "log" | "translator">,
): Promise<boolean> {
  const url = `${REGISTRY}/${version}`;
  try {
    const response = await app.fetch(url);
    return response.ok;
  } catch (error) {
    app.log.warn(
      app.translator.t('Cannot reach the registry for "{url}": {why}', {
        url,
        why: describeFailure(error),
      }),
    );
    return false;
  }
}
