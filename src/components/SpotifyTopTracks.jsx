import { useEffect, useState } from "react";

const RANGES = [
  { value: "short_term", label: "Past month" },
  { value: "medium_term", label: "6 months" },
  { value: "long_term", label: "Past year" },
];

export default function SpotifyTopTracks() {
  const [range, setRange] = useState("short_term");
  const [tracks, setTracks] = useState([]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const response = await fetch(`/api/spotify/top-tracks?range=${range}`);
        if (!response.ok) throw new Error("Request failed");
        const data = await response.json();
        if (!cancelled) {
          setTracks(data.tracks ?? []);
          setFailed(false);
        }
      } catch {
        if (!cancelled) setFailed(true);
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [range]);

  return (
    <div className="mt-4 space-y-4">
      <div className="flex gap-4 text-sm">
        {RANGES.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            aria-pressed={range === value}
            onClick={() => setRange(value)}
            className={
              range === value
                ? "font-bold text-purple-500"
                : "text-slate-500 hover:text-purple-500"
            }
          >
            {label}
          </button>
        ))}
      </div>

      {failed ? (
        <p className="sub-description">Couldn't load these right now.</p>
      ) : (
        <div className="space-y-3">
          {tracks.map((track) => (
            <a
              key={track.url}
              href={track.url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-4 hover:text-purple-500"
            >
              <span className="w-4 text-slate-400">{track.rank}</span>
              {track.albumArt && (
                <img
                  src={track.albumArt}
                  alt=""
                  className="w-12 h-12 rounded shadow-sm"
                />
              )}
              <div>
                <div className="font-medium">{track.name}</div>
                <div className="text-sm text-slate-500">{track.artists}</div>
              </div>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}