import re
from dataclasses import dataclass, field

_TIME_RE = re.compile(
    r"(\d+):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d+):(\d{2}):(\d{2})[,.](\d{1,3})"
)
_TAG_RE = re.compile(r"<[^>]+>")


@dataclass
class Cue:
    index: int
    start_ms: int
    end_ms: int
    text: str
    lines: list[str] = field(default_factory=list)
    zh: str | None = None


def _to_ms(h: str, m: str, s: str, frac: str) -> int:
    return ((int(h) * 60 + int(m)) * 60 + int(s)) * 1000 + int(frac.ljust(3, "0"))


def parse_srt(content: str) -> list[Cue]:
    content = content.lstrip("\ufeff")
    cues: list[Cue] = []
    blocks = re.split(r"\n\s*\n", content.replace("\r\n", "\n").strip())
    idx = 0
    for block in blocks:
        lines = [ln.strip() for ln in block.split("\n") if ln.strip()]
        if not lines:
            continue
        time_line = None
        time_pos = -1
        for pos, line in enumerate(lines):
            if _TIME_RE.search(line):
                time_line = line
                time_pos = pos
                break
        if time_line is None:
            continue
        m = _TIME_RE.search(time_line)
        assert m is not None
        start = _to_ms(*m.group(1, 2, 3, 4))
        end = _to_ms(*m.group(5, 6, 7, 8))
        text_lines = [_TAG_RE.sub("", ln).replace("\\N", " ").strip() for ln in lines[time_pos + 1 :]]
        text_lines = [ln for ln in text_lines if ln]
        text = " ".join(text_lines).strip()
        if not text or end <= start:
            continue
        idx += 1
        cues.append(Cue(index=idx, start_ms=start, end_ms=end, text=text, lines=text_lines))
    return cues
