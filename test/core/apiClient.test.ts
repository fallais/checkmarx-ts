import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApiClient, TokenManager } from '../../src/core/apiClient.js';
import { createConfiguration } from '../../src/core/configuration.js';
import type { CxError } from '../../src/core/errors.js';

/**
 * A fake identity provider and API. Each issued token invalidates the previous
 * ones; tests expire the current token through `expireTokens()`.
 */
class FakeServer {
  tokenCalls = 0;
  apiCalls: string[] = [];
  expiredStatus = 401;
  expiresIn: number | string | undefined = undefined;
  /** When set, the API answers with this status whatever the token. */
  forcedStatus: number | undefined;

  private issued = 0;
  private valid = new Set<string>();
  private readonly server: Server;

  constructor() {
    this.server = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        if (req.url === '/token') {
          this.tokenCalls += 1;
          const token = `tok${++this.issued}`;
          this.valid = new Set([token]);
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ access_token: token, expires_in: this.expiresIn }));
          return;
        }
        const token = (req.headers.authorization ?? '').replace('Bearer ', '');
        this.apiCalls.push(token);
        if (this.forcedStatus !== undefined) {
          res.statusCode = this.forcedStatus;
          res.end('forced');
          return;
        }
        if (!this.valid.has(token)) {
          res.statusCode = this.expiredStatus;
          res.end('token expired');
          return;
        }
        res.end(JSON.stringify({ token }));
      });
    });
  }

  expireTokens(): void {
    this.valid.clear();
  }

  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()));
  }
}

describe('ApiClient token handling', () => {
  let server: FakeServer;
  let baseUrl: string;
  let client: ApiClient;

  const usedToken = async (): Promise<string> =>
    (JSON.parse((await client.getRequest(`${baseUrl}/api`)).text) as { token: string }).token;

  beforeEach(async () => {
    server = new FakeServer();
    baseUrl = await server.start();
    client = new ApiClient(
      createConfiguration({
        tokenUrl: `${baseUrl}/token`,
        grantType: 'password',
        loggingLevel: 'SILENT',
        timeout: 5,
      }),
    );
  });

  afterEach(async () => {
    await client.close();
    await server.stop();
  });

  it('renews the token on 401 and keeps working', async () => {
    expect(await usedToken()).toBe('tok1');
    server.expireTokens();
    expect(await usedToken()).toBe('tok2');
    expect(server.tokenCalls).toBe(2);
  });

  it('renews the token when an expired token is answered with 403', async () => {
    server.expiredStatus = 403;
    expect(await usedToken()).toBe('tok1');
    server.expireTokens();

    // Used to throw on every request until the process restarted.
    expect(await usedToken()).toBe('tok2');
    expect(await usedToken()).toBe('tok2');
    expect(server.tokenCalls).toBe(2);
  });

  it('throws a genuine 403 after a single token refresh and retry', async () => {
    await usedToken();
    server.forcedStatus = 403;
    server.apiCalls = [];

    await expect(client.getRequest(`${baseUrl}/api`)).rejects.toMatchObject({
      code: 403,
    } satisfies Partial<CxError>);
    expect(server.apiCalls).toEqual(['tok1', 'tok2']);
    expect(server.tokenCalls).toBe(2);
  });

  it('caches the token fetched by a direct refreshToken() call', async () => {
    expect(await usedToken()).toBe('tok1');

    const fresh = await client.refreshToken();

    expect(fresh).toBe('tok2');
    server.apiCalls = [];
    expect(await usedToken()).toBe('tok2');
    expect(server.apiCalls).toEqual(['tok2']);
    expect(server.tokenCalls).toBe(2);
  });

  it('renews the token before expires_in runs out', async () => {
    // One second of lifetime leaves half a second of margin: renewed after 0.5s.
    server.expiresIn = 1;
    expect(await usedToken()).toBe('tok1');
    expect(await usedToken()).toBe('tok1');

    await new Promise((resolve) => setTimeout(resolve, 600));
    server.apiCalls = [];

    expect(await usedToken()).toBe('tok2');
    // Renewed up front, so the expired token was never sent.
    expect(server.apiCalls).toEqual(['tok2']);
  });

  it('accepts expires_in sent as a string', async () => {
    server.expiresIn = '1';
    await usedToken();
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(await usedToken()).toBe('tok2');
  });
});

describe('TokenManager', () => {
  it('renews ahead of expiry, with up to 60 seconds of margin', async () => {
    let now = 0;
    let issued = 0;
    const manager = new TokenManager(
      async () => ({ accessToken: `tok${++issued}`, expiresIn: 3600 }),
      () => now,
    );

    expect(await manager.getToken()).toBe('tok1');
    now = 3539_000;
    expect(await manager.getToken()).toBe('tok1');
    now = 3540_000;
    expect(await manager.getToken()).toBe('tok2');
  });

  it('keeps a token without a known lifetime until it is refreshed', async () => {
    let now = 0;
    let issued = 0;
    const manager = new TokenManager(
      async () => `tok${++issued}`,
      () => now,
    );

    expect(await manager.getToken()).toBe('tok1');
    now = 1e12;
    expect(await manager.getToken()).toBe('tok1');
    expect(await manager.refreshToken()).toBe('tok2');
    expect(await manager.getToken()).toBe('tok2');
  });

  it('shares a single refresh between concurrent callers', async () => {
    let calls = 0;
    const manager = new TokenManager(async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return `tok${calls}`;
    });

    const tokens = await Promise.all([
      manager.getToken(),
      manager.getToken(),
      manager.refreshToken(),
    ]);

    expect(tokens).toEqual(['tok1', 'tok1', 'tok1']);
    expect(calls).toBe(1);
  });

  it('keeps the previous token when a refresh fails', async () => {
    let fail = false;
    const manager = new TokenManager(async () => {
      if (fail) throw new Error('idp down');
      return 'tok1';
    });

    await manager.getToken();
    fail = true;
    await expect(manager.refreshToken()).rejects.toThrow('idp down');
    expect(await manager.getToken()).toBe('tok1');
  });
});
