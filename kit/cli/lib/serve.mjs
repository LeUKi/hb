// What the simulator's two servers share (npm run page and its --form): a
// page's own files or the service it is on, its SDK line pointed at this
// computer, and answers in JSON.
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { KitError } from "./files.mjs";

/** What a page writes; served from the simulator here. */
const SITE_SDK = "https://hb.lafi.sh/sdk/v1.js";
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
};

/** A file of the page's folder; the SDK line of an .html pointed here. */
export async function servePage(folder, sdkUrl, request, response) {
  const path = decodeURIComponent(new URL(request.url, "http://x").pathname);
  const file = resolve(
    folder,
    `.${path.endsWith("/") ? `${path}index.html` : path}`,
  );
  if (file !== folder && !file.startsWith(folder + sep)) {
    response.writeHead(403).end();
    return;
  }
  let body;
  try {
    body = await readFile(file);
  } catch {
    response
      .writeHead(404, { "content-type": "text/plain; charset=utf-8" })
      .end(`找不到 ${path}`);
    return;
  }
  const type = TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";
  if (extname(file).toLowerCase() === ".html")
    body = body.toString("utf8").replaceAll(SITE_SDK, sdkUrl);
  response
    .writeHead(200, { "content-type": type, "cache-control": "no-store" })
    .end(body);
}

/**
 * A page under an 地址参数: each request passed to the service at `target`
 * (its origin), the site's SDK pointed at the simulator in what it answers
 * as HTML, so the page and its own interface stay one site, as online.
 */
export async function proxyPage(target, sdkUrl, request, response) {
  const address = new URL(request.url, target);
  const body =
    request.method === "GET" || request.method === "HEAD"
      ? undefined
      : await new Promise((done, failed) => {
          const chunks = [];
          request.on("data", (chunk) => chunks.push(chunk));
          request.on("end", () => done(Buffer.concat(chunks)));
          request.on("error", failed);
        });
  const headers = { ...request.headers };
  for (const name of ["host", "connection", "accept-encoding"])
    delete headers[name];
  let answer;
  try {
    answer = await fetch(address, {
      method: request.method,
      headers,
      body,
      redirect: "manual",
    });
  } catch {
    response
      .writeHead(502, { "content-type": "text/plain; charset=utf-8" })
      .end(`连不上 ${target}：先把服务跑起来（比如 npx wrangler dev）`);
    return;
  }
  let out = Buffer.from(await answer.arrayBuffer());
  if ((answer.headers.get("content-type") ?? "").includes("text/html"))
    out = Buffer.from(out.toString("utf8").replaceAll(SITE_SDK, sdkUrl));
  const back = Object.fromEntries(answer.headers);
  for (const name of [
    "content-encoding",
    "content-length",
    "transfer-encoding",
    // Who may embed it names the site, not this simulator.
    "x-frame-options",
  ])
    delete back[name];
  const policy = back["content-security-policy"];
  if (policy) {
    const rest = policy
      .split(";")
      .filter((rule) => !/^\s*frame-ancestors\b/i.test(rule))
      .join(";");
    if (rest.trim()) back["content-security-policy"] = rest;
    else delete back["content-security-policy"];
  }
  response.writeHead(answer.status, back).end(out);
}

export const json = (response, value, status = 200, headers = {}) =>
  response
    .writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    })
    .end(JSON.stringify(value));

export async function bodyOf(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

function listen(server, port, host) {
  return new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(port, host, () => done(server.address().port));
  });
}

/**
 * Both servers up: the simulator on 127.0.0.1 at `port`, the page on
 * localhost at the next one (0: any two) — another site, as online.
 */
export async function listenBoth(hostServer, pageServer, port) {
  try {
    const hostPort = await listen(hostServer, port, "127.0.0.1");
    const pagePort = await listen(
      pageServer,
      port === 0 ? 0 : port + 1,
      "localhost",
    );
    return {
      hostUrl: `http://127.0.0.1:${hostPort}`,
      pageOrigin: `http://localhost:${pagePort}`,
    };
  } catch (error) {
    hostServer.close();
    pageServer.close();
    if (error?.code === "EADDRINUSE")
      throw new KitError(
        `端口 ${port} 或 ${port + 1} 被占用了：换一个，比如 npm run page -- --port 8740`,
      );
    throw error;
  }
}

/** Both down, whoever is still connected. */
export async function closeBoth(hostServer, pageServer) {
  hostServer.closeAllConnections();
  pageServer.closeAllConnections();
  await Promise.all([
    new Promise((done) => hostServer.close(done)),
    new Promise((done) => pageServer.close(done)),
  ]);
}
