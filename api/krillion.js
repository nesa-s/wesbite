import { createHash, timingSafeEqual } from "node:crypto";
import { BlobNotFoundError, head, list, put } from "@vercel/blob";

export const STATS_PATHNAME = "krillion/stats.json";
export const MAX_BODY_BYTES = 200 * 1024;
export const MAX_HISTORY_ENTRIES = 1000;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const POST_ORIGINS = new Set([
  "https://krillion.io",
  "https://www.krillion.io",
]);
const GET_CACHE_CONTROL = "public, s-maxage=60, stale-while-revalidate=300";
const NUMBER_FIELDS = [
  "bestScore",
  "currentStreak",
  "maxStreak",
  "gamesPlayed",
  "totalScore",
];

function sha256(value) {
  return createHash("sha256").update(String(value), "utf8").digest();
}

export function safeEqual(left, right) {
  return timingSafeEqual(sha256(left), sha256(right));
}

export function isValidDateString(value) {
  if (typeof value !== "string" || !DATE_RE.test(value)) {
    return false;
  }

  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function asNonNegativeNumber(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return value;
}

function scoresFromHistory(history) {
  if (!history || typeof history !== "object" || Array.isArray(history)) {
    return [];
  }

  const scores = [];
  for (const [date, entry] of Object.entries(history)) {
    if (!isValidDateString(date) || !entry || typeof entry !== "object") {
      continue;
    }

    const score = asNonNegativeNumber(entry.score);
    if (score === null) {
      continue;
    }

    scores.push({ date, score });
  }

  scores.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  if (scores.length > MAX_HISTORY_ENTRIES) {
    return scores.slice(scores.length - MAX_HISTORY_ENTRIES);
  }

  return scores;
}

export function sanitizeStats(raw, syncedAt = new Date().toISOString()) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }

  const stats = {};
  for (const field of NUMBER_FIELDS) {
    const value = asNonNegativeNumber(raw[field]);
    if (value === null) {
      return null;
    }
    stats[field] = value;
  }

  if (!isValidDateString(raw.lastPlayedDate)) {
    return null;
  }

  stats.lastPlayedDate = raw.lastPlayedDate;
  stats.scores = scoresFromHistory(raw.history);
  stats.syncedAt = syncedAt;
  return stats;
}

export function readBearerToken(header) {
  if (typeof header !== "string") {
    return null;
  }

  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1] : null;
}

export function authorizeSyncRequest(header, expectedKey) {
  if (!expectedKey) {
    return { ok: false, status: 503 };
  }

  const token = readBearerToken(header);
  if (!token || !safeEqual(token, expectedKey)) {
    return { ok: false, status: 401 };
  }

  return { ok: true };
}

function headerValue(headers, name) {
  if (!headers) {
    return undefined;
  }

  const direct = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(direct)) {
    return direct[0];
  }
  return direct;
}

function applyPostCors(req, res) {
  const origin = headerValue(req.headers, "origin");
  if (typeof origin === "string" && POST_ORIGINS.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  }
}

async function readRequestBody(req) {
  const contentLength = Number(headerValue(req.headers, "content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return { tooLarge: true };
  }

  if (req.body !== undefined && req.body !== null && req.body !== "") {
    if (typeof req.body === "string") {
      if (Buffer.byteLength(req.body, "utf8") > MAX_BODY_BYTES) {
        return { tooLarge: true };
      }
      try {
        return { value: JSON.parse(req.body) };
      } catch {
        return { invalid: true };
      }
    }

    if (Buffer.isBuffer(req.body)) {
      if (req.body.length > MAX_BODY_BYTES) {
        return { tooLarge: true };
      }
      try {
        return { value: JSON.parse(req.body.toString("utf8")) };
      } catch {
        return { invalid: true };
      }
    }

    if (typeof req.body === "object") {
      const serialized = JSON.stringify(req.body);
      if (Buffer.byteLength(serialized, "utf8") > MAX_BODY_BYTES) {
        return { tooLarge: true };
      }
      return { value: req.body };
    }

    return { invalid: true };
  }

  if (typeof req[Symbol.asyncIterator] !== "function") {
    return { invalid: true };
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      return { tooLarge: true };
    }
    chunks.push(buffer);
  }

  if (chunks.length === 0) {
    return { invalid: true };
  }

  try {
    return { value: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
  } catch {
    return { invalid: true };
  }
}

function isNotFoundError(error) {
  return (
    error instanceof BlobNotFoundError ||
    error?.name === "BlobNotFoundError" ||
    error?.constructor?.name === "BlobNotFoundError"
  );
}

async function findStatsBlobUrl(blob) {
  try {
    const metadata = await blob.head(STATS_PATHNAME);
    if (metadata?.url) {
      return metadata.url;
    }
  } catch (error) {
    if (!isNotFoundError(error)) {
      // Fall through to list() if head() fails for another reason.
    }
  }

  const listed = await blob.list({ prefix: STATS_PATHNAME, limit: 10 });
  const match = listed?.blobs?.find((item) => item.pathname === STATS_PATHNAME);
  return match?.url ?? null;
}

function publicStatsFromStored(payload) {
  if (!payload || typeof payload !== "object") {
    return null;
  }

  if (payload.stats && typeof payload.stats === "object") {
    return payload.stats;
  }

  if (typeof payload.bestScore === "number") {
    return payload;
  }

  return null;
}

export function createKrillionHandler(deps = {}) {
  const blob = {
    head: deps.head ?? head,
    list: deps.list ?? list,
    put: deps.put ?? put,
  };
  const fetchImpl = deps.fetch ?? fetch;
  const getSyncKey = deps.getSyncKey ?? (() => process.env.KRILLION_SYNC_KEY);
  const now = deps.now ?? (() => new Date());

  return async function handler(req, res) {
    const method = req.method ?? "GET";

    if (method === "OPTIONS") {
      applyPostCors(req, res);
      res.setHeader("Allow", "GET, POST, OPTIONS");
      return res.status(204).end();
    }

    if (method === "GET") {
      res.setHeader("Cache-Control", GET_CACHE_CONTROL);

      try {
        const url = await findStatsBlobUrl(blob);
        if (!url) {
          return res.status(200).json({ stats: null });
        }

        const response = await fetchImpl(url);
        if (!response.ok) {
          return res.status(200).json({ stats: null });
        }

        const payload = await response.json();
        return res.status(200).json({ stats: publicStatsFromStored(payload) });
      } catch {
        return res.status(200).json({ stats: null });
      }
    }

    if (method === "POST") {
      applyPostCors(req, res);

      const auth = authorizeSyncRequest(
        headerValue(req.headers, "authorization"),
        getSyncKey()
      );
      if (!auth.ok) {
        const message = auth.status === 503 ? "Unavailable" : "Unauthorized";
        return res.status(auth.status).json({ error: message });
      }

      try {
        const body = await readRequestBody(req);
        if (body.tooLarge) {
          return res.status(413).json({ error: "Payload too large" });
        }
        if (body.invalid) {
          return res.status(400).json({ error: "Invalid stats" });
        }

        const stats = sanitizeStats(body.value, now().toISOString());
        if (!stats) {
          return res.status(400).json({ error: "Invalid stats" });
        }

        await blob.put(STATS_PATHNAME, JSON.stringify({ stats }), {
          access: "public",
          addRandomSuffix: false,
          allowOverwrite: true,
          contentType: "application/json",
          cacheControlMaxAge: 60,
        });

        return res.status(200).json({ ok: true });
      } catch {
        return res.status(500).json({ error: "Could not save stats" });
      }
    }

    res.setHeader("Allow", "GET, POST, OPTIONS");
    return res.status(405).json({ error: "Method not allowed" });
  };
}

export default createKrillionHandler();
