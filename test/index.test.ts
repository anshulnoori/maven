import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import app from "../src/index";

const BASE = "https://maven.anshulnoori.com";
const AUTH = { Authorization: `Basic ${btoa("publisher:secret")}` };
const fetch = (path: string, init?: RequestInit) =>
  app.request(`${BASE}${path}`, init, env);
const put = (
  path: string,
  body: string,
  headers: Record<string, string> = AUTH,
) =>
  fetch(path, {
    method: "PUT",
    body,
    headers: { ...headers, "Content-Length": String(body.length) },
  });
const get = (path: string) => fetch(path);

const RELEASE = "/releases/com/example/lib/1.0.0";
const SNAPSHOT = "/snapshots/com/example/lib/1.1.0-SNAPSHOT";

it("challenges uploads without the publishing credentials", async () => {
  const anonymous = await put(`${RELEASE}/lib-1.0.0.jar`, "jar", {});
  expect(anonymous.status).toBe(401);
  expect(anonymous.headers.get("WWW-Authenticate")).toMatch(/^Basic /);
  const wrong = { Authorization: `Basic ${btoa("publisher:wrong")}` };
  expect((await put(`${RELEASE}/lib-1.0.0.jar`, "jar", wrong)).status).toBe(
    401,
  );
  expect((await get(`${RELEASE}/lib-1.0.0.jar`)).status).toBe(404);
});

it("serves uploads anonymously with Maven content types", async () => {
  expect((await put(`${RELEASE}/lib-1.0.0.pom`, "<project/>")).status).toBe(
    201,
  );
  const response = await get(`${RELEASE}/lib-1.0.0.pom`);
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toBe("application/xml");
  expect(await response.text()).toBe("<project/>");
  const head = await fetch(`${RELEASE}/lib-1.0.0.pom`, { method: "HEAD" });
  expect(head.headers.get("Content-Length")).toBe("10");
});

it("never overwrites a release file but rewrites its metadata", async () => {
  expect((await put(`${RELEASE}/lib-1.0.0.jar.sha1`, "first")).status).toBe(
    201,
  );
  expect((await put(`${RELEASE}/lib-1.0.0.jar.sha1`, "second")).status).toBe(
    409,
  );
  expect(await (await get(`${RELEASE}/lib-1.0.0.jar.sha1`)).text()).toBe(
    "first",
  );

  const metadata = "/releases/com/example/lib/maven-metadata.xml.sha1";
  expect((await put(metadata, "v1")).status).toBe(201);
  expect((await put(metadata, "v2")).status).toBe(201);
  expect(await (await get(metadata)).text()).toBe("v2");
});

it("keeps SNAPSHOT versions in /snapshots and releases in /releases", async () => {
  expect(
    (await put("/releases/com/example/lib/1.1.0-SNAPSHOT/lib.jar", "x")).status,
  ).toBe(400);
  expect(
    (await put("/snapshots/com/example/lib/1.0.0/lib-1.0.0.jar", "x")).status,
  ).toBe(400);
  expect(
    (await put("/snapshots/g-SNAPSHOT/lib/1.0.0/lib-1.0.0.jar", "x")).status,
  ).toBe(400);
  expect(
    (await put(`${SNAPSHOT}/lib-1.1.0-20261202.120000-1.jar`, "a")).status,
  ).toBe(201);
  expect((await put(`${SNAPSHOT}/maven-metadata.xml`, "b")).status).toBe(201);
  expect((await put(`${SNAPSHOT}/maven-metadata.xml`, "c")).status).toBe(201);
  expect(
    (await put("/snapshots/com/example/lib/maven-metadata.xml", "d")).status,
  ).toBe(201);
});

it("deletes a directory only with credentials", async () => {
  await put(`${RELEASE}/lib-1.0.0.jar`, "jar");
  await put(`${RELEASE}/lib-1.0.0.pom`, "pom");
  const directory = "/releases/com/example/";
  expect((await fetch(directory, { method: "DELETE" })).status).toBe(401);
  expect(
    (await fetch(directory, { method: "DELETE", headers: AUTH })).status,
  ).toBe(200);
  expect((await get(`${RELEASE}/lib-1.0.0.jar`)).status).toBe(404);
});
