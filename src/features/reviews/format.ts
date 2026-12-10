// Display helpers for reviews. Pure, so the server render and the browser
// agree: the time zone is fixed rather than taken from wherever the code runs.

const DATE_FORMAT = new Intl.DateTimeFormat("en-PH", {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZone: "Asia/Manila",
});

/** "Dec 10, 2026", or an empty string for a timestamp that does not parse. */
export function formatReviewDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : DATE_FORMAT.format(date);
}

/** "4.5": one decimal, always, so 4 and 4.0 do not read as different scores. */
export function formatAverage(average: number): string {
  return average.toFixed(1);
}

export function reviewCountLabel(count: number): string {
  return `${count.toLocaleString("en-PH")} ${count === 1 ? "review" : "reviews"}`;
}
