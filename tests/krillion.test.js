import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  authorizeSyncRequest,
  createKrillionHandler,
  MAX_BODY_BYTES,
  sanitizeStats,
  STATS_PATHNAME,
} from "../api/krillion.js";

const SAMPLE_RAW = {
  bestScore: 420,
  currentStreak: 2,
  maxStreak: 9,
  gamesPlayed: 19,
  totalScore: 5400,
  lastPlayedDate: "2026-12-31",
  history: {
    "2026-11-12": {
      dayNumber: 2,
      score: 310,
      tiers: ["a"],
      results: [1, 2],
      runId: "secret-run",
      revision: 4,
    },
    "2026-11-11": {
      dayNumber: 1,
      score: 280,
      tiers: ["b"],
      results: [3],
      runId: "another-run",
    },
  },
};

function createMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    ended: false,
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      this.ended = true;
      return this;
    },
    end() {
      this.ended = true;
      return this;
    },
  };
}

describe("sanitizeStats", () => {
  it("keeps public fields and maps history to dated scores", () => {
    const stats = sanitizeStats(SAMPLE_RAW, "2027-01-01T00:00:00.000Z");

    assert.deepEqual(stats, {
      bestScore: 420,
      currentStreak: 2,
      maxStreak: 9,
      gamesPlayed: 19,
      totalScore: 5400,
      lastPlayedDate: "2026-12-31",
      scores: [
        { date: "2026-11-11", score: 280 },
        { date: "2026-11-12", score: 310 },
      ],
      syncedAt: "2027-01-01T00:00:00.000Z",
    });
    assert.equal("runId" in stats.scores[0], false);
    assert.equal("history" in stats, false);
  });

  it("rejects negative, missing, or non-finite numbers", () => {
    assert.equal(sanitizeStats({ ...SAMPLE_RAW, bestScore: -1 }), null);
    assert.equal(sanitizeStats({ ...SAMPLE_RAW, totalScore: Number.NaN }), null);
    assert.equal(sanitizeStats({ ...SAMPLE_RAW, gamesPlayed: "19" }), null);
    const missing = { ...SAMPLE_RAW };
    delete missing.maxStreak;
    assert.equal(sanitizeStats(missing), null);
  });

  it("rejects invalid lastPlayedDate values", () => {
    assert.equal(sanitizeStats({ ...SAMPLE_RAW, lastPlayedDate: "12-31-2026" }), null);
    assert.equal(sanitizeStats({ ...SAMPLE_RAW, lastPlayedDate: "2026-13-01" }), null);
  });

  it("drops invalid history entries and caps length", () => {
    const history = {
      "not-a-date": { score: 10 },
      "2026-01-01": { score: -4 },
      "2027-12-31": { score: 12, runId: "drop-me" },
    };

    for (let i = 0; i < 1005; i += 1) {
      const date = new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10);
      history[date] = { score: i };
    }

    const stats = sanitizeStats({ ...SAMPLE_RAW, history });
    assert.equal(stats.scores.length, 1000);
    assert.equal(stats.scores[0].date > "2024-01-01", true);
    assert.equal(stats.scores.at(-1).date, "2027-12-31");
    assert.deepEqual(stats.scores.at(-1), { date: "2027-12-31", score: 12 });
  });
});

describe("authorizeSyncRequest", () => {
  it("returns 503 when the env var is missing", () => {
    assert.deepEqual(authorizeSyncRequest("Bearer secret", ""), { ok: false, status: 503 });
    assert.deepEqual(authorizeSyncRequest("Bearer secret", undefined), {
      ok: false,
      status: 503,
    });
  });

  it("returns 401 for missing or wrong tokens", () => {
    assert.deepEqual(authorizeSyncRequest(undefined, "secret"), { ok: false, status: 401 });
    assert.deepEqual(authorizeSyncRequest("Bearer nope", "secret"), {
      ok: false,
      status: 401,
    });
    assert.deepEqual(authorizeSyncRequest("secret", "secret"), { ok: false, status: 401 });
  });

  it("accepts a matching bearer token", () => {
    assert.deepEqual(authorizeSyncRequest("Bearer secret", "secret"), { ok: true });
  });
});

describe("createKrillionHandler", () => {
  it("returns stored stats on GET and hides blob failures", async () => {
    const stored = { stats: sanitizeStats(SAMPLE_RAW, "2027-01-01T00:00:00.000Z") };
    const handler = createKrillionHandler({
      head: async () => ({ url: "https://blob.example/krillion/stats.json" }),
      list: async () => ({ blobs: [] }),
      fetch: async () => ({
        ok: true,
        json: async () => stored,
      }),
    });

    const res = createMockRes();
    await handler({ method: "GET", headers: {} }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(
      res.headers["cache-control"],
      "public, s-maxage=60, stale-while-revalidate=300"
    );
    assert.deepEqual(res.body, stored);

    const failing = createKrillionHandler({
      head: async () => {
        throw new Error("blob down");
      },
      list: async () => {
        throw new Error("blob down");
      },
    });
    const failedRes = createMockRes();
    await failing({ method: "GET", headers: {} }, failedRes);
    assert.equal(failedRes.statusCode, 200);
    assert.deepEqual(failedRes.body, { stats: null });
    assert.equal(JSON.stringify(failedRes.body).includes("blob down"), false);
  });

  it("returns stats null when nothing is stored", async () => {
    const notFound = new Error("missing");
    notFound.name = "BlobNotFoundError";

    const handler = createKrillionHandler({
      head: async () => {
        throw notFound;
      },
      list: async () => ({ blobs: [] }),
    });

    const res = createMockRes();
    await handler({ method: "GET", headers: {} }, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { stats: null });
  });

  it("rejects unauthorized POSTs and writes sanitized stats when authorized", async () => {
    const puts = [];
    const handler = createKrillionHandler({
      getSyncKey: () => "sync-secret",
      now: () => new Date("2027-01-01T00:00:00.000Z"),
      put: async (pathname, body, options) => {
        puts.push({ pathname, body, options });
        return { url: "https://blob.example/krillion/stats.json" };
      },
    });

    const unauthorized = createMockRes();
    await handler(
      {
        method: "POST",
        headers: {
          origin: "https://krillion.io",
          authorization: "Bearer wrong",
        },
        body: SAMPLE_RAW,
      },
      unauthorized
    );
    assert.equal(unauthorized.statusCode, 401);
    assert.equal(puts.length, 0);

    const missingKey = createKrillionHandler({
      getSyncKey: () => "",
    });
    const unavailable = createMockRes();
    await missingKey(
      {
        method: "POST",
        headers: { authorization: "Bearer sync-secret" },
        body: SAMPLE_RAW,
      },
      unavailable
    );
    assert.equal(unavailable.statusCode, 503);

    const ok = createMockRes();
    await handler(
      {
        method: "POST",
        headers: {
          origin: "https://www.krillion.io",
          authorization: "Bearer sync-secret",
        },
        body: SAMPLE_RAW,
      },
      ok
    );

    assert.equal(ok.statusCode, 200);
    assert.deepEqual(ok.body, { ok: true });
    assert.equal(ok.headers["access-control-allow-origin"], "https://www.krillion.io");
    assert.equal(puts.length, 1);
    assert.equal(puts[0].pathname, STATS_PATHNAME);
    assert.deepEqual(puts[0].options, {
      access: "public",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "application/json",
      cacheControlMaxAge: 60,
    });

    const written = JSON.parse(puts[0].body);
    assert.equal(written.stats.scores[0].date, "2026-11-11");
    assert.equal(written.stats.runId, undefined);
    assert.equal(JSON.stringify(written).includes("secret-run"), false);
  });

  it("handles CORS preflight, oversized bodies, and unsupported methods", async () => {
    const handler = createKrillionHandler({
      getSyncKey: () => "sync-secret",
    });

    const preflight = createMockRes();
    await handler(
      { method: "OPTIONS", headers: { origin: "https://krillion.io" } },
      preflight
    );
    assert.equal(preflight.statusCode, 204);
    assert.equal(preflight.headers["access-control-allow-origin"], "https://krillion.io");
    assert.equal(
      preflight.headers["access-control-allow-headers"],
      "Authorization, Content-Type"
    );

    const tooLarge = createMockRes();
    await handler(
      {
        method: "POST",
        headers: {
          authorization: "Bearer sync-secret",
          "content-length": String(MAX_BODY_BYTES + 1),
        },
        body: SAMPLE_RAW,
      },
      tooLarge
    );
    assert.equal(tooLarge.statusCode, 413);

    const method = createMockRes();
    await handler({ method: "PUT", headers: {} }, method);
    assert.equal(method.statusCode, 405);
  });
});
