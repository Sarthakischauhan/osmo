"""AST and tokenizer guard tests for Osmo server code standards."""

from __future__ import annotations

import ast
import tokenize
from pathlib import Path

SRC_ROOT = Path(__file__).resolve().parents[1] / "src" / "osmo_server"
BANNED_CALLS = frozenset({"getattr", "hasattr"})
ALLOWED_PRAGMAS = ("noqa", "type:", "pragma:", "pyright:")


def test_no_getattr_or_hasattr_in_server_src() -> None:
    violations: list[str] = []
    for path in sorted(SRC_ROOT.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in BANNED_CALLS:
                rel = path.relative_to(SRC_ROOT.parent)
                violations.append(f"{rel}:{node.lineno}: banned call {node.func.id}()")
    assert not violations, "Banned attribute reflection calls found:\n" + "\n".join(violations)


def test_no_midfile_comments_in_server_src() -> None:
    violations: list[str] = []
    for path in sorted(SRC_ROOT.rglob("*.py")):
        with path.open("rb") as handle:
            seen_code = False
            for tok in tokenize.tokenize(handle.readline):
                if tok.type in (
                    tokenize.ENCODING,
                    tokenize.NL,
                    tokenize.NEWLINE,
                    tokenize.INDENT,
                    tokenize.DEDENT,
                    tokenize.ENDMARKER,
                ):
                    continue
                if tok.type == tokenize.STRING and not seen_code:
                    continue
                if tok.type == tokenize.COMMENT:
                    text = tok.string.strip()
                    if seen_code and not any(pragma in text for pragma in ALLOWED_PRAGMAS):
                        rel = path.relative_to(SRC_ROOT.parent)
                        violations.append(f"{rel}:{tok.start[0]}: mid-file comment {text!r}")
                    continue
                seen_code = True
    assert not violations, "Mid-file comments found (comments allowed only at top of file):\n" + "\n".join(violations)
