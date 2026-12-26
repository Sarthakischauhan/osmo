"""AST guard tests for Osmo server code standards."""

from __future__ import annotations

import ast
from pathlib import Path

SRC_ROOT = Path(__file__).resolve().parents[1] / "src" / "osmo_server"
BANNED_CALLS = frozenset({"getattr", "hasattr"})


def test_no_getattr_or_hasattr_in_server_src() -> None:
    violations: list[str] = []
    for path in sorted(SRC_ROOT.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in BANNED_CALLS:
                rel = path.relative_to(SRC_ROOT.parent)
                violations.append(f"{rel}:{node.lineno}: banned call {node.func.id}()")
    assert not violations, "Banned attribute reflection calls found:\n" + "\n".join(violations)
