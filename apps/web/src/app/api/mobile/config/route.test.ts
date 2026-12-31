import { execFile } from "node:child_process";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { RouteKind } from "next/dist/server/route-kind";
import {
  AppRouteRouteModule,
  type AppRouteRouteHandlerContext,
} from "next/dist/server/route-modules/app-route/module.compiled.js";
import { unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import nextConfig from "../../../../../next.config";
import * as route from "./route";

const execFileAsync = promisify(execFile);
const REPO_ROOT = fileURLToPath(
  new URL("../../../../../../..", import.meta.url),
);
const IOS_CONTRACT_FIXTURE = fileURLToPath(
  new URL(
    "../../../../../../ios/test/fixtures/mobile-config-contract.ts",
    import.meta.url,
  ),
);
const MOBILE_CONFIG_PATH = "/api/mobile/config";

const appRouteModule = new AppRouteRouteModule({
  definition: {
    // SAFETY: Next.js declares RouteKind as an ambient const enum with
    // RouteKind.APP_ROUTE = "APP_ROUTE"; isolatedModules disallows runtime enum access.
    kind: "APP_ROUTE" as RouteKind.APP_ROUTE,
    page: "/api/mobile/config/route",
    pathname: MOBILE_CONFIG_PATH,
    filename: "route",
    bundlePath: "app/api/mobile/config/route",
  },
  distDir: ".next",
  relativeProjectDir: "",
  resolvedPagePath: "apps/web/src/app/api/mobile/config/route.ts",
  nextConfigOutput: undefined,
  userland: () => ({ ...route, generateStaticParams: undefined }),
});

const routeContext: AppRouteRouteHandlerContext = {
  params: {},
  renderOpts: {
    cacheLifeProfiles: { default: { stale: 0, revalidate: 0, expire: 0 } },
    staticPageGenerationTimeout: 60,
    cacheComponents: false,
    validationLevel: "warning",
    experimental: {
      isRoutePPREnabled: false,
      authInterrupts: false,
      useCacheTimeout: 0,
      durableUseCacheEntries: false,
    },
    waitUntil: undefined,
    onClose: () => {},
    onAfterTaskError: undefined,
  },
  previewProps: {
    previewModeId: "",
    previewModeSigningKey: "",
    previewModeEncryptionKey: "",
  },
  sharedContext: {
    buildId: "test",
    deploymentId: "",
  },
};

let server: http.Server;
let origin: string;

function setMobileEnv(env: {
  readonly siteUrl?: string;
  readonly convexUrl?: string;
  readonly convexSiteUrl?: string;
}) {
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", env.siteUrl ?? "");
  vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", env.convexUrl ?? "");
  vi.stubEnv("NEXT_PUBLIC_CONVEX_SITE_URL", env.convexSiteUrl ?? "");
}

function sendRawHttp(
  method: string,
  path = MOBILE_CONFIG_PATH,
  headers: Record<string, string> = {},
): Promise<{
  readonly status: number;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: string;
}> {
  const target = new URL(path, origin);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method,
        headers,
      },
      (res) => {
        const chunks: Array<Buffer> = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

async function runIosContractChecks(
  requests: ReadonlyArray<
    | { readonly mode: "discover"; readonly serverOrigin: string }
    | {
        readonly mode: "parse";
        readonly serverOrigin: string;
        readonly payload: unknown;
      }
  >,
): Promise<ReadonlyArray<unknown>> {
  const { stdout } = await execFileAsync("bun", ["run", IOS_CONTRACT_FIXTURE], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      IOS_CONTRACT_INPUT: JSON.stringify(requests),
    },
  });
  const parsed: unknown = JSON.parse(stdout.trim());
  if (!Array.isArray(parsed)) {
    throw new Error("Expected array result from iOS contract check");
  }
  return parsed;
}

async function handleNextHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> {
  const url = new URL(req.url ?? "/", origin);
  if (url.pathname !== MOBILE_CONFIG_PATH) {
    res.writeHead(404, { "cache-control": "no-store" }).end();
    return;
  }

  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else if (value !== undefined) {
      headers.set(key, value);
    }
  }

  const method = req.method ?? "GET";
  const nextRequest = new NextRequest(url, { method, headers });
  const response = await appRouteModule.handle(nextRequest, routeContext);
  const responseHeaders: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    responseHeaders[key] = value;
  });
  const body = method === "HEAD" ? undefined : await response.text();
  res.writeHead(response.status, responseHeaders);
  res.end(body);
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    void handleNextHttpRequest(req, res).catch(() => {
      if (!res.headersSent) {
        res.writeHead(500, { "cache-control": "no-store" });
      }
      res.end();
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${address.port}`;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

describe("GET /api/mobile/config HTTP contract", () => {
  it("enforces Next.js App Router read-only methods and security headers without redirects", async () => {
    setMobileEnv({
      siteUrl: "https://reader.bhekani.com",
      convexUrl: "https://fixture-reader.convex.cloud",
      convexSiteUrl: "https://fixture-reader.convex.site",
    });

    expect(route.dynamic).toBe("force-dynamic");
    expect(Object.keys(route).sort()).toEqual(["GET", "dynamic"]);

    const head = await sendRawHttp("HEAD");
    expect(head.status).toBe(200);
    expect(head.headers["cache-control"]).toBe("no-store");
    expect(head.body).toBe("");

    const options = await sendRawHttp("OPTIONS");
    expect(options.status).toBe(204);
    expect(options.headers.allow).toBe("GET, HEAD, OPTIONS");

    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const response = await sendRawHttp(method);
      expect(response.status).toBe(405);
    }

    for (const url of [
      "https://reader.bhekani.com/api/mobile/config",
      "https://marginalia-drab.vercel.app/api/mobile/config",
    ]) {
      const configResponse = await unstable_getResponseFromNextConfig({
        url,
        nextConfig,
      });
      expect(configResponse.headers.get("location")).toBeNull();
      expect(configResponse.headers.get("x-content-type-options")).toBe(
        "nosniff",
      );
      expect(configResponse.headers.get("referrer-policy")).toBe("no-referrer");
    }
  });

  it("ignores spoofed host, forwarded, query, and credential headers", async () => {
    setMobileEnv({
      siteUrl: " https://READ.Example.org:8443/\n",
      convexUrl: "https://fixture-reader.convex.cloud\n",
      convexSiteUrl: "https://fixture-reader.convex.site ",
    });

    const response = await sendRawHttp(
      "GET",
      `${MOBILE_CONFIG_PATH}?redirect=https://attacker.example`,
      {
        host: "attacker.example",
        "x-forwarded-host": "attacker.example",
        "x-forwarded-proto": "http",
        forwarded: "host=attacker.example;proto=http",
        origin: "https://attacker.example",
        cookie: "better-auth.session_token=secret-session-canary",
        authorization: "Bearer secret-bearer-canary",
      },
    );

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("application/json");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["set-cookie"]).toBeUndefined();
    expect(response.headers.location).toBeUndefined();
    expect(response.body).not.toContain("attacker.example");
    expect(response.body).not.toContain("secret-session-canary");
    expect(response.body).not.toContain("secret-bearer-canary");
    expect(JSON.parse(response.body)).toEqual({
      version: 1,
      authBaseUrl: "https://read.example.org:8443/api/auth",
      convexUrl: "https://fixture-reader.convex.cloud",
      convexSiteUrl: "https://fixture-reader.convex.site",
      capabilities: {
        password: true,
        passkey: true,
        twoFactor: true,
        browserPasskeySignIn: false,
        convexJwt: true,
        mobileProtocolVersions: [1],
      },
    });
  });

  it("proves hosted, self-hosted, and loopback HTTP responses against the current iOS decoder", async () => {
    const cases = [
      {
        env: {
          siteUrl: "https://reader.bhekani.com",
          convexUrl: "https://hosted-reader.convex.cloud",
        },
        expectedOrigin: "https://reader.bhekani.com",
        isDefaultServer: true,
        expectedConvexUrl: "https://hosted-reader.convex.cloud",
        expectedConvexSiteUrl: "https://hosted-reader.convex.site",
      },
      {
        env: {
          siteUrl: "https://read.example.org",
          convexUrl: "https://a.convex.cloud.convex.cloud",
        },
        expectedOrigin: "https://read.example.org",
        isDefaultServer: false,
        expectedConvexUrl: "https://a.convex.cloud.convex.cloud",
        expectedConvexSiteUrl: "https://a.convex.cloud.convex.site",
      },
      {
        env: {
          siteUrl: "https://read.example.org:8443/",
          convexUrl: "https://convex.example.org",
          convexSiteUrl: "https://convex-site.example.org:8443",
        },
        expectedOrigin: "https://read.example.org:8443",
        isDefaultServer: false,
        expectedConvexUrl: "https://convex.example.org",
        expectedConvexSiteUrl: "https://convex-site.example.org:8443",
      },
      {
        env: {
          siteUrl: "https://lyrid.localhost",
          convexUrl: "http://127.0.0.1:3210",
          convexSiteUrl: "http://127.0.0.1:3211",
        },
        expectedOrigin: "https://lyrid.localhost",
        isDefaultServer: false,
        expectedConvexUrl: "http://127.0.0.1:3210",
        expectedConvexSiteUrl: "http://127.0.0.1:3211",
      },
      {
        env: {
          siteUrl: "https://read.example.org",
          convexUrl: "https://127.0.0.1.nip.io",
          convexSiteUrl: "https://127.0.0.1.nip.io:8443",
        },
        expectedOrigin: "https://read.example.org",
        isDefaultServer: false,
        expectedConvexUrl: "https://127.0.0.1.nip.io",
        expectedConvexSiteUrl: "https://127.0.0.1.nip.io:8443",
      },
    ] as const;

    const parseChecks: Array<{
      readonly mode: "parse";
      readonly serverOrigin: string;
      readonly payload: unknown;
    }> = [];

    for (const scenario of cases) {
      setMobileEnv(scenario.env);
      const response = await sendRawHttp("GET");
      expect(response.status).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      parseChecks.push({
        mode: "parse",
        serverOrigin: scenario.expectedOrigin,
        payload: JSON.parse(response.body),
      });
    }

    // Leave the loopback server configured for its own origin for live discovery.
    setMobileEnv({
      siteUrl: origin,
      convexUrl: "http://127.0.0.1:3210",
      convexSiteUrl: "http://127.0.0.1:3211",
    });

    const [liveResult, ...parsedResults] = await runIosContractChecks([
      { mode: "discover", serverOrigin: origin },
      ...parseChecks,
    ]);

    const expectedCapabilities = {
      password: true,
      passkey: true,
      twoFactor: true,
      browserPasskeySignIn: false,
      convexJwt: true,
      mobileProtocolVersions: [1],
    };

    expect(liveResult).toEqual({
      ok: true,
      value: {
        serverOrigin: origin,
        isDefaultServer: false,
        sessionContainerKey: `server:${origin}`,
        configVersion: 1,
        protocolVersion: 1,
        authBaseUrl: `${origin}/api/auth`,
        convexUrl: "http://127.0.0.1:3210",
        convexSiteUrl: "http://127.0.0.1:3211",
        capabilities: expectedCapabilities,
      },
    });

    expect(parsedResults).toEqual(
      cases.map((scenario) => ({
        ok: true,
        value: {
          serverOrigin: scenario.expectedOrigin,
          isDefaultServer: scenario.isDefaultServer,
          sessionContainerKey: `server:${scenario.expectedOrigin}`,
          configVersion: 1,
          protocolVersion: 1,
          authBaseUrl: `${scenario.expectedOrigin}/api/auth`,
          convexUrl: scenario.expectedConvexUrl,
          convexSiteUrl: scenario.expectedConvexSiteUrl,
          capabilities: expectedCapabilities,
        },
      })),
    );
  });

  it("fails safely with 503 and no leaked values on missing or unsafe config", async () => {
    const secretCanary = "super-secret-env-canary-9a8b7c";
    const invalidConfigs = [
      {
        convexUrl: "https://fixture.convex.cloud",
        convexSiteUrl: "https://fixture.convex.site",
      },
      {
        siteUrl: "https://read.example.org",
        convexSiteUrl: "https://fixture.convex.site",
      },
      {
        siteUrl: "https://read.example.org",
        convexUrl: "https://convex.example.org",
      },
      {
        siteUrl: "http://localhost:3107",
        convexUrl: "http://127.0.0.1:3210",
      },
      {
        siteUrl: "https://read.example.org",
        convexUrl: "https://fixture.convex.cloud",
        convexSiteUrl: `[SENSITIVE]-${secretCanary}`,
      },
      {
        siteUrl: "http://read.example.org",
        convexUrl: "https://fixture.convex.cloud",
        convexSiteUrl: "https://fixture.convex.site",
      },
      {
        siteUrl: "https://read.example.org",
        convexUrl: "http://127.0.0.1:3210",
        convexSiteUrl: "http://127.0.0.1:3211",
      },
      {
        siteUrl: "https://read.example.org",
        convexUrl: "https://localhost:3210",
        convexSiteUrl: "https://localhost:3211",
      },
      {
        siteUrl: "https://read.example.org",
        convexUrl: "https://localhost.:3210",
        convexSiteUrl: "https://localhost.:3211",
      },
      {
        siteUrl: "https://read.example.org",
        convexUrl: "https://127.0.0.2:3210",
        convexSiteUrl: "https://127.0.0.2:3211",
      },
      {
        siteUrl: "https://read.example.org",
        convexUrl: "https://[::ffff:127.0.0.1]:3210",
        convexSiteUrl: "https://[::ffff:127.0.0.1]:3211",
      },
      {
        siteUrl: `https://user:${secretCanary}@read.example.org`,
        convexUrl: "https://fixture.convex.cloud",
        convexSiteUrl: "https://fixture.convex.site",
      },
      {
        siteUrl: "https://fixture.convex.cloud",
        convexUrl: "https://fixture.convex.cloud",
        convexSiteUrl: "https://fixture.convex.site",
      },
      {
        siteUrl: "https://read.example.org/unexpected-path",
        convexUrl: "https://fixture.convex.cloud",
        convexSiteUrl: "https://fixture.convex.site",
      },
      {
        siteUrl: "http://lyrid.localhost",
        convexUrl: "http://127.0.0.1:3210",
        convexSiteUrl: "http://127.0.0.1:3211",
      },
      {
        siteUrl: "https://.localhost",
        convexUrl: "http://127.0.0.1:3210",
        convexSiteUrl: "http://127.0.0.1:3211",
      },
      {
        siteUrl: "https://read.example.org.",
        convexUrl: "https://fixture.convex.cloud",
        convexSiteUrl: "https://fixture.convex.site",
      },
      {
        siteUrl: "https://a..b.example.org",
        convexUrl: "https://fixture.convex.cloud",
        convexSiteUrl: "https://fixture.convex.site",
      },
    ];

    for (const invalid of invalidConfigs) {
      setMobileEnv(invalid);
      const response = await sendRawHttp("GET");
      expect(response.status).toBe(503);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.body).not.toContain(secretCanary);
      expect(response.body).not.toContain("read.example.org");
      expect(response.body).not.toContain("fixture.convex");
      expect(JSON.parse(response.body)).toEqual({
        code: "unavailable",
        error: "Mobile configuration unavailable.",
      });
    }

    // Prove the real iOS ServerDiscovery client classifies safe 503 failure over HTTP.
    setMobileEnv({});
    const [failure] = await runIosContractChecks([
      { mode: "discover", serverOrigin: origin },
    ]);
    expect(failure).toEqual({
      ok: false,
      error: {
        _tag: "Discovery.HttpStatusError",
        status: 503,
      },
    });
  });
});
