import { useEffect, useState } from "react";

function formatAverage(totalScore, gamesPlayed) {
  if (!gamesPlayed) {
    return 0;
  }
  return Math.round(totalScore / gamesPlayed);
}

export default function KrillionStats({ children }) {
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;

    async function loadStats() {
      try {
        const response = await fetch("/api/krillion");
        if (!response.ok) {
          if (!cancelled) {
            setStats(null);
            setLoading(false);
          }
          return;
        }

        const data = await response.json();
        if (!cancelled) {
          setStats(data.stats ?? null);
          setLoading(false);
        }
      } catch {
        if (!cancelled) {
          setStats(null);
          setLoading(false);
        }
      }
    }

    loadStats();

    return () => {
      cancelled = true;
    };
  }, []);

  if (loading || !stats) {
    return null;
  }

  const scores = Array.isArray(stats.scores) ? stats.scores : [];
  const maxScore = scores.reduce(
    (highest, entry) => (entry.score > highest ? entry.score : highest),
    0
  );

  const cards = [
    { label: "Best score", value: stats.bestScore },
    { label: "Average", value: formatAverage(stats.totalScore, stats.gamesPlayed) },
    { label: "Games played", value: stats.gamesPlayed },
    { label: "Longest streak", value: `${stats.maxStreak} days` },
  ];

  return (
    <>
      {children}
      <div className="mt-4 space-y-4">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {cards.map((card) => (
            <div
              key={card.label}
              className="rounded-lg border border-slate-200 dark:border-slate-700 p-3"
            >
              <div className="text-sm text-slate-500 dark:text-slate-400">
                {card.label}
              </div>
              <div className="text-xl font-semibold">{card.value}</div>
            </div>
          ))}
        </div>

        {scores.length > 0 ? (
          <div className="flex items-end gap-1 h-24">
            {scores.map((entry) => {
              const height =
                maxScore > 0 ? `${(entry.score / maxScore) * 100}%` : "0%";
              return (
                <div
                  key={entry.date}
                  title={`${entry.date}: ${entry.score}`}
                  className="flex-1 rounded-t bg-purple-400 hover:bg-purple-600"
                  style={{ height }}
                />
              );
            })}
          </div>
        ) : null}

        <p className="text-sm text-slate-500 dark:text-slate-400">
          score per dive · last played {stats.lastPlayedDate}
        </p>
      </div>
    </>
  );
}
