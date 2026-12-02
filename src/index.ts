// An object's R2 key is its URL path, e.g. releases/com/anshulnoori/gum/core/0.1.0/core-0.1.0.jar.
import { Hono, type Context } from "hono";
import { basicAuth } from "hono/basic-auth";
import { HTTPException } from "hono/http-exception";

type Env = {
  Bindings: {
    BUCKET: R2Bucket;
    MAVEN_USERNAME?: string;
    MAVEN_PASSWORD?: string;
  };
};

const REPOSITORIES = ["releases", "snapshots"];

const CONTENT_TYPES: Record<string, string> = {
  jar: "application/java-archive",
  pom: "application/xml",
  xml: "application/xml",
  module: "application/json",
  json: "application/json",
  md5: "text/plain",
  sha1: "text/plain",
  sha256: "text/plain",
  sha512: "text/plain",
  asc: "text/plain",
  txt: "text/plain",
};

const app = new Hono<Env>();

function keyOf(c: Context<Env>): string {
  try {
    return decodeURIComponent(new URL(c.req.url).pathname).slice(1);
  } catch {
    throw new HTTPException(400, { message: "Malformed path.\n" });
  }
}

function inRepository(key: string): boolean {
  return REPOSITORIES.includes(key.split("/")[0]);
}

function isMetadata(key: string): boolean {
  return key.split("/").pop()!.startsWith("maven-metadata.xml");
}

app.on(["PUT", "DELETE"], "*", async (c, next) => {
  const { MAVEN_USERNAME: username, MAVEN_PASSWORD: password } = c.env;
  if (!username || !password)
    return c.text("Publishing is not configured.\n", 503);
  return basicAuth({ username, password, realm: "maven.anshulnoori.com" })(
    c,
    next,
  );
});

app.put("*", async (c) => {
  const key = keyOf(c);
  const segments = key.split("/");
  if (
    !inRepository(key) ||
    segments.length < 3 ||
    segments.some((s) => s === "" || s === "." || s === "..")
  ) {
    return c.text("Upload to /releases/<path> or /snapshots/<path>.\n", 400);
  }
  const length = c.req.header("Content-Length");
  if (length === undefined || c.req.raw.body === null)
    return c.text("Content-Length is required.\n", 411);

  const release = segments[0] === "releases";
  if (release && segments.some((s) => s.endsWith("-SNAPSHOT"))) {
    return c.text("SNAPSHOT versions go to /snapshots.\n", 400);
  }
  // The artifact-level maven-metadata.xml is the only snapshot file outside a -SNAPSHOT directory.
  if (!release && !segments.at(-2)!.endsWith("-SNAPSHOT") && !isMetadata(key)) {
    return c.text("/snapshots only accepts -SNAPSHOT versions.\n", 400);
  }
  const immutable = release && !isMetadata(key);
  const stored = await c.env.BUCKET.put(
    key,
    c.req.raw.body,
    immutable ? { onlyIf: new Headers({ "If-None-Match": "*" }) } : undefined,
  );
  if (!stored)
    return c.text(
      `${key} is already published; releases cannot be overwritten.\n`,
      409,
    );
  return c.body(null, 201);
});

// A path ending in "/" deletes everything under it.
app.delete("*", async (c) => {
  const key = keyOf(c);
  if (!inRepository(key) || !key.includes("/")) return c.notFound();
  if (!key.endsWith("/")) {
    await c.env.BUCKET.delete(key);
    return c.body(null, 204);
  }
  let deleted = 0;
  let listed: R2Objects;
  do {
    listed = await c.env.BUCKET.list({ prefix: key });
    if (listed.objects.length > 0)
      await c.env.BUCKET.delete(listed.objects.map((o) => o.key));
    deleted += listed.objects.length;
  } while (listed.truncated);
  return c.text(`Deleted ${deleted} files.\n`);
});

// Hono also routes HEAD here and drops the body.
app.get("*", async (c) => {
  const key = keyOf(c);
  if (key === "" || key.endsWith("/")) return listing(c, key);
  if (REPOSITORIES.includes(key)) return c.redirect(`/${key}/`, 301);
  if (!inRepository(key)) return c.notFound();

  const object =
    c.req.method === "HEAD"
      ? await c.env.BUCKET.head(key)
      : await c.env.BUCKET.get(key, { onlyIf: c.req.raw.headers });
  if (!object) return c.notFound();

  const extension = key.includes(".") ? key.split(".").pop()! : "";
  const headers = new Headers({
    "Content-Type": CONTENT_TYPES[extension] ?? "application/octet-stream",
    "Content-Length": String(object.size),
    ETag: object.httpEtag,
    "Last-Modified": object.uploaded.toUTCString(),
    "Cache-Control": release(key) ? "public, max-age=86400" : "no-cache",
  });
  if ("body" in object)
    return new Response((object as R2ObjectBody).body, { headers });
  if (c.req.method === "HEAD") return new Response(null, { headers });
  // get() returns no body when a conditional header fails.
  const notModified =
    c.req.header("If-None-Match") || c.req.header("If-Modified-Since");
  return new Response(null, { status: notModified ? 304 : 412, headers });
});

function release(key: string): boolean {
  return key.startsWith("releases/") && !isMetadata(key);
}

async function listing(c: Context<Env>, prefix: string): Promise<Response> {
  const directories: string[] = [];
  const files: R2Object[] = [];
  if (prefix === "") {
    directories.push(...REPOSITORIES.map((r) => `${r}/`));
  } else {
    if (!inRepository(prefix)) return c.notFound();
    let cursor: string | undefined;
    do {
      const listed = await c.env.BUCKET.list({
        prefix,
        delimiter: "/",
        cursor,
      });
      directories.push(...listed.delimitedPrefixes);
      files.push(...listed.objects);
      cursor = listed.truncated ? listed.cursor : undefined;
    } while (cursor);
    if (
      !REPOSITORIES.includes(prefix.slice(0, -1)) &&
      directories.length + files.length === 0
    ) {
      return c.notFound();
    }
  }
  const escape = (s: string) =>
    s.replace(
      /[&<>"]/g,
      (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!,
    );
  const link = (key: string) => {
    const name = key.slice(prefix.length);
    const href = name.split("/").map(encodeURIComponent).join("/");
    return `<a href="${escape(href)}">${escape(name)}</a>`;
  };
  const rows = [
    ...(prefix === "" ? [] : [`<a href="../">../</a>`]),
    ...directories.map(link),
    ...files.map(
      (f) =>
        link(f.key) +
        " ".repeat(Math.max(1, 60 - f.key.length + prefix.length)) +
        `${f.uploaded.toISOString().slice(0, 16).replace("T", " ")}  ${f.size}`,
    ),
  ];
  const title = escape(`maven.anshulnoori.com/${prefix}`);
  return c.html(
    `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
      `<h1>${title}</h1><pre>${rows.join("\n")}</pre>`,
    200,
    { "Cache-Control": "no-cache" },
  );
}

export default app;
