import { rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'tsup';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Builds the package with its real tsup config, since the bug only exists once each
 * entry point is bundled separately. The output sits under node_modules so the
 * bundles resolve their dependencies.
 */
const outDir = resolve('node_modules/.cache/checkmarx-ts-bundle-test');

type Module = Record<string, any>;
let esm: { root: Module; sast: Module; sca: Module };
let cjs: { root: Module; sast: Module; sca: Module };

beforeAll(async () => {
  await build({ outDir, dts: false, sourcemap: false, silent: true });
  const load = (path: string) => import(pathToFileURL(resolve(outDir, path)).href);
  esm = {
    root: await load('index.js'),
    sast: await load('sast/index.js'),
    sca: await load('sca/index.js'),
  };
  const require = createRequire(import.meta.url);
  cjs = {
    root: require(resolve(outDir, 'index.cjs')),
    sast: require(resolve(outDir, 'sast/index.cjs')),
    sca: require(resolve(outDir, 'sca/index.cjs')),
  };
}, 60_000);

afterAll(() => rm(outDir, { recursive: true, force: true }));

describe('errors across entry points and module formats', () => {
  it('bundles a separate copy of the error classes per entry point', () => {
    // The premise of the fix: if this ever fails, the bundles share one class.
    expect(esm.sast.CxError).not.toBe(esm.root.CxError);
  });

  it('exports the error classes from every entry point', () => {
    for (const entry of [esm.root, esm.sast, esm.sca, cjs.root, cjs.sast, cjs.sca]) {
      expect(typeof entry.CxError).toBe('function');
      expect(typeof entry.NotFoundError).toBe('function');
      expect(typeof entry.BadRequestError).toBe('function');
    }
  });

  it('matches instanceof whichever copy created the error', () => {
    const copies = [esm.root, esm.sast, esm.sca, cjs.root, cjs.sast, cjs.sca];
    for (const thrower of copies) {
      for (const checker of copies) {
        expect(new thrower.NotFoundError('x') instanceof checker.CxError).toBe(true);
        expect(new thrower.NotFoundError('x') instanceof checker.NotFoundError).toBe(true);
        expect(new thrower.BadRequestError('x') instanceof checker.NotFoundError).toBe(false);
        expect(new thrower.CxError('x', 500) instanceof checker.NotFoundError).toBe(false);
      }
    }
  });

  it('catches an error thrown by a checkmarx-ts/sast API with the root CxError', async () => {
    // No token URL is reachable: the sast bundle's client throws while authenticating.
    const projects = new esm.sast.ProjectsApi({
      baseUrl: 'http://127.0.0.1:9',
      username: 'u',
      password: 'p',
      loggingLevel: 'SILENT',
      timeout: 2,
    });
    projects.apiClient.configuration.tokenUrl = undefined;

    const error = await projects.getAllProjectDetails().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(esm.root.CxError);
    expect(error).toBeInstanceOf(cjs.root.CxError);
  });
});
