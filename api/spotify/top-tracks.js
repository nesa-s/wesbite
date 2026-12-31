import {
  refreshAccessToken,
  fetchTopTracks,
  formatTopTracks,
} from "../lib/spotify.js";

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const RANGES = ["short_term", "medium_term", "long_term"];
const cache = {};

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const range = RANGES.includes(req.query.range)
    ? req.query.range
    : "short_term";

  try {
    const cached = cache[range];
    if (!cached || Date.now() - cached.fetchedAt > CACHE_TTL_MS) {
      const accessToken = await refreshAccessToken();
      const tracks = await fetchTopTracks(accessToken, range);
      cache[range] = {
        tracks: formatTopTracks(tracks),
        fetchedAt: Date.now(),
      };
    }

    res.setHeader("Cache-Control", "public, max-age=3600");
    return res.status(200).json({ tracks: cache[range].tracks });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: "Could not load top tracks" });
  }
}