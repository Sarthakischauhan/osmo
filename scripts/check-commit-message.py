#!/usr/bin/env python3
import re
import sys
from pathlib import Path

HEADER = re.compile(
    r"(?:feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(?:\([a-zA-Z0-9][a-zA-Z0-9._/-]*\))?!?: [^\s].*"
)


def main() -> int:
    message = Path(sys.argv[1]).read_text(encoding="utf-8") if len(sys.argv) == 2 else ""
    header = message.splitlines()[0] if message else ""
    if HEADER.fullmatch(header):
        return 0
    print(
        f"Invalid commit subject: {header!r}\nUse type(scope): description, e.g. fix(server): close the browser with its thread",
        file=sys.stderr,
    )
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
