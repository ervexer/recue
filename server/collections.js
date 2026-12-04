import pg from "pg";
import {isCollectionState} from "../src/collection-state.js";

const schema = `
  DO $$
  BEGIN
    PERFORM pg_advisory_xact_lock(814062510);
    CREATE TABLE IF NOT EXISTS recue_collections (
      browser_id uuid PRIMARY KEY,
      revision integer NOT NULL,
      collections jsonb NOT NULL
    );
  END $$;
`;
const browserKey = /^Bearer ([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;
const bodyLimit = 4 * 1024 * 1024;

function respond(response, status, body) {
  response.writeHead(status, {"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store"});
  response.end(JSON.stringify(body));
}

async function readUpdate(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request.iterator({destroyOnReturn: false})) {
    length += chunk.length;
    if (length > bodyLimit) {
      request.resume();
      return {error: 413};
    }
    chunks.push(chunk);
  }

  try {
    const update = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (Number.isInteger(update?.revision) && update.revision >= 0 &&
        update.revision < 2147483647 && isCollectionState(update.collections)) {
      return update;
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return {error: 400};
}

export function collectionsApi(databaseUrl) {
  const pool = databaseUrl ? new pg.Pool({
    connectionString: databaseUrl,
    enableChannelBinding: true,
    connectionTimeoutMillis: 15000
  }) : null;
  let ready;

  function initialize() {
    ready ??= pool.query(schema).catch(error => {
      ready = undefined;
      throw error;
    });
    return ready;
  }

  async function read(browserId) {
    const result = await pool.query(
      "SELECT revision, collections FROM recue_collections WHERE browser_id = $1",
      [browserId]
    );
    return result.rows[0] ?? {revision: 0, collections: null};
  }

  async function write(browserId, {revision, collections}) {
    const parameters = [browserId, JSON.stringify(collections)];
    if (revision === 0) {
      return pool.query(
        `INSERT INTO recue_collections (browser_id, revision, collections) VALUES ($1, 1, $2)
         ON CONFLICT (browser_id) DO NOTHING RETURNING revision`,
        parameters
      );
    }
    return pool.query(
      `UPDATE recue_collections SET collections = $2, revision = revision + 1
       WHERE browser_id = $1 AND revision = $3 RETURNING revision`,
      [...parameters, revision]
    );
  }

  pool?.on("error", error => console.error("RE:CUE database connection error:", error.code ?? error.name));

  function attach(server) {
    server.httpServer?.once("close", () => { void pool?.end(); });
    server.middlewares.use("/api/collections", async (request, response) => {
      if (request.method !== "GET" && request.method !== "PUT") {
        response.setHeader("Allow", "GET, PUT");
        return respond(response, 405, {});
      }
      const browserId = request.headers.authorization?.match(browserKey)?.[1];
      if (!browserId) return respond(response, 401, {});

      if (!pool) return respond(response, request.method === "GET" ? 200 : 503, {configured: false});

      try {
        if (request.method === "GET") {
          await initialize();
          return respond(response, 200, {configured: true, ...await read(browserId)});
        }

        if (request.headers["content-type"]?.split(";")[0] !== "application/json") {
          return respond(response, 415, {});
        }
        const update = await readUpdate(request);
        if (update.error) return respond(response, update.error, {});

        await initialize();
        const result = await write(browserId, update);
        if (!result.rowCount) return respond(response, 409, await read(browserId));
        return respond(response, 200, result.rows[0]);
      } catch (error) {
        console.error("RE:CUE database request failed:", error.code ?? error.name);
        return respond(response, 503, {});
      }
    });
  }

  return {name: "recue-collections", configureServer: attach, configurePreviewServer: attach};
}
