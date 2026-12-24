"""The agent's GitHub tools: fixed `gh api` calls built from checked parts, reads without approval, writes with it."""

from __future__ import annotations

import json
from collections.abc import Sequence
from typing import Any, cast

import pytest

from symphony_server.github import GitHub, GitHubReadTool, GitHubWriteTool, NOT_READY, gh_error
from symphony_server.settings import DEFAULT_APPROVAL_TOOLS, DEFAULT_TOOL_CATEGORIES, TOOL_CATEGORIES
from symphony_server.turn_events import activity_label


class Gh:
    """A stand-in gh: answers each path from `replies`, records every argv."""

    def __init__(self, replies: dict[str, Any], code: int = 0, err: str = "") -> None:
        self.replies, self.code, self.err = replies, code, err
        self.calls: list[list[str]] = []

    async def __call__(self, args: Sequence[str]) -> tuple[int, str, str]:
        self.calls.append(list(args))
        path = args[5]
        return self.code, json.dumps(self.replies.get(path, {})), self.err


async def read(gh: Gh, **args: Any) -> Any:
    return json.loads(await GitHubReadTool(GitHub(gh)).execute(sink=cast(Any, None), args=args))


async def write(gh: Gh, **args: Any) -> Any:
    return json.loads(await GitHubWriteTool(GitHub(gh)).execute(sink=cast(Any, None), args=args))


async def test_opening_a_pull_request_from_a_pushed_branch() -> None:
    pull = {"number": 43, "title": "Voice hand-off", "state": "open", "draft": False, "merged_at": None, "user": {"login": "s"},
            "head": {"ref": "voice-handoff-speed"}, "base": {"ref": "main"}, "html_url": "https://github.com/o/r/pull/43"}
    gh = Gh({"repos/o/r": {"default_branch": "main"}, "repos/o/r/pulls": pull})
    answer = await write(gh, action="create_pull", repo="o/r", title="Voice hand-off", head="voice-handoff-speed", body="@/etc/passwd")
    assert answer["created"] == "pull request" and answer["number"] == 43 and answer["url"].endswith("/pull/43")
    post = gh.calls[-1]
    assert post[:6] == ["api", "-X", "POST", "-H", "Accept: application/vnd.github+json", "repos/o/r/pulls"]
    # Raw fields (-f): a body that starts with @ is text, not a file gh would read.
    assert ["-f", "body=@/etc/passwd"] == post[post.index("body=@/etc/passwd") - 1 : post.index("body=@/etc/passwd") + 1]
    assert ["-f", "base=main"] == post[post.index("base=main") - 1 : post.index("base=main") + 1]
    assert ["-F", "draft=false"] == post[-2:]


@pytest.mark.parametrize(
    "args",
    [
        {"action": "create_pull", "repo": "../etc", "title": "t", "head": "b"},
        {"action": "create_pull", "repo": "o/r", "title": "t", "head": "--help"},
        {"action": "create_pull", "repo": "o/r", "title": "t", "head": "a..b"},
        {"action": "create_pull", "repo": "o/r", "title": " ", "head": "b"},
        {"action": "comment", "repo": "o/r", "number": 0, "body": "hi"},
        {"action": "comment", "repo": "o/r", "number": 3, "body": "hi", "path": "x"},
    ],
)
async def test_a_write_with_bad_parts_reaches_no_gh(args: dict[str, Any]) -> None:
    gh = Gh({})
    assert "error" in await write(gh, **args)
    assert gh.calls == []


async def test_reads_are_trimmed_and_checked() -> None:
    gh = Gh({"repos/o/r/pulls?state=open&per_page=30": [{"number": 1, "title": "a", "user": {"login": "x"}, "head": {"ref": "h"}, "base": {"ref": "main"}, "merged_at": None}]})
    assert (await read(gh, action="pulls", repo="o/r"))[0] == {
        "number": 1, "title": "a", "state": None, "draft": None, "merged": False, "author": "x", "head": "h", "base": "main", "url": None, "updated": None,
    }
    assert "error" in await read(gh, action="pulls", repo="not a repo")
    assert "error" in await read(gh, action="pull", repo="o/r")


async def test_gh_missing_or_signed_out_says_how_to_set_it_up() -> None:
    assert (await read(Gh({}, code=127, err=NOT_READY), action="me"))["error"] == NOT_READY
    assert "gh auth login" in gh_error(1, "", "To get started with GitHub CLI, please run:  gh auth login")
    assert gh_error(1, json.dumps({"message": "Validation Failed"}), "HTTP 422") == "GitHub refused: Validation Failed"


def test_github_is_on_by_default_and_writes_wait_for_approval() -> None:
    assert "github" in DEFAULT_TOOL_CATEGORIES
    assert TOOL_CATEGORIES["github_read"] == TOOL_CATEGORIES["github_write"] == "github"
    assert "github_write" in DEFAULT_APPROVAL_TOOLS and "github_read" not in DEFAULT_APPROVAL_TOOLS
    assert activity_label("github_write", {"action": "create_pull", "repo": "o/r"}) == "Opening a pull request · o/r"
