/** Mastery dots: mastery 0-5 rendered as small filled circles. */
export default function MasteryDots({
  mastery,
  size = "sm",
}: {
  mastery: number;
  size?: "sm" | "md";
}) {
  const dim = size === "sm" ? "h-1.5 w-1.5" : "h-2 w-2";
  return (
    <span className="inline-flex items-center gap-0.5" title={`掌握度 ${mastery}/5`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <span
          key={i}
          className={`${dim} rounded-full ${
            i <= mastery
              ? mastery >= 4
                ? "bg-mint"
                : mastery >= 2
                  ? "bg-glow"
                  : "bg-amber2"
              : "bg-ink-1/10"
          }`}
        />
      ))}
    </span>
  );
}
