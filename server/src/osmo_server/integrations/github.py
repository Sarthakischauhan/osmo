"""GitHub for the background agent, through the user's own GitHub CLI (`gh`) on this machine.

Osmo's server runs on the user's computer, where `gh auth login` already holds their sign-in, so the agent can do
what they would do on github.com without a browser or a password: see their repositories, branches, pull requests
and issues, and open a pull request, an issue or a comment.

- `github_read` only reads (no approval). `github_write` changes something on GitHub and waits for the user's
  Approve on screen (it is in OSMO_APPROVAL_TOOLS by default), with the repository and what it would write.
- Every call is `gh api` on a fixed REST path built here from checked parts (owner/repo, numbers, branch names): no
  shell, and no path or flag the model writes itself. The agent sees a trimmed JSON answer.
- Where there is no sign-in, the user can give an access token for the task (`request_secret`, agent/secrets.py). It
  goes to `gh` in the environment of that one command, never as an argument, and the agent does not see it.
- It cannot change code: a pull request is opened from a branch that is already pushed.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
from collections.abc import Awaitable, Callable, Sequence
from typing import Any, Literal

from core_harness import EventSink, Tool
from pydantic import BaseModel, ConfigDict, Field, SecretStr, ValidationError

GH_PLACES = ("/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh")
TIMEOUT_S = 30.0
OUTPUT_MAX = 2_000_000
LIST_MAX = 30
BODY_MAX = 4000
NOT_READY = (
    "GitHub is not set up on this computer: install the GitHub CLI (brew install gh) and sign in with gh auth login, "
    "then try again."
)
ASK_FOR_TOKEN = " Or ask the user for a GitHub access token with request_secret (use github), then try again."

REPO = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})/[A-Za-z0-9._-]{1,100}$")
BRANCH = re.compile(r"^(?!-)(?!.*\.\.)(?!.*//)[A-Za-z0-9._/-]{1,200}(?<!\.lock)(?<!/)$")
HEAD = re.compile(r"^(?:[A-Za-z0-9-]{1,39}:)?(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$")

Runner = Callable[[Sequence[str]], Awaitable[tuple[int, str, str]]]


def find_gh() -> str | None:
    configured = os.getenv("OSMO_GH_PATH")
    if configured:
        return configured if os.access(configured, os.X_OK) else None
    found = shutil.which("gh")
    if found:
        return found
    return next((place for place in GH_PLACES if os.access(place, os.X_OK)), None)


def gh_with(token: Callable[[], SecretStr | None]) -> Runner:

    async def run(args: Sequence[str]) -> tuple[int, str, str]:
        return await run_gh(args, token())

    return run


async def run_gh(args: Sequence[str], token: SecretStr | None = None) -> tuple[int, str, str]:
    gh = find_gh()
    if gh is None:
        return 127, "", NOT_READY
    given = {"GH_TOKEN": token.get_secret_value()} if token is not None else {}
    process = await asyncio.create_subprocess_exec(
        gh, *args, stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
        env={**os.environ, "GH_PROMPT_DISABLED": "1", "GH_NO_UPDATE_NOTIFIER": "1", "NO_COLOR": "1", **given},
    )
    try:
        out, err = await asyncio.wait_for(process.communicate(), timeout=TIMEOUT_S)
    except TimeoutError:
        process.kill()
        await process.wait()
        return 124, "", "GitHub did not answer in time"
    return process.returncode or 0, out[:OUTPUT_MAX].decode("utf-8", "replace"), err[-2000:].decode("utf-8", "replace")


class ReadArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: Literal["me", "repos", "branches", "pulls", "pull", "issues", "issue"]
    repo: str = Field(default="", description="owner/name, for everything but me and repos.")
    number: int = Field(default=0, ge=0, description="pull, issue: its number.")
    state: Literal["open", "closed", "all"] = "open"


class WriteArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: Literal["create_pull", "create_issue", "comment"]
    repo: str
    title: str = Field(default="", max_length=256)
    body: str = Field(default="", max_length=60000)
    head: str = Field(default="", description="create_pull: the pushed branch with the changes (owner:branch from a fork).")
    base: str = Field(default="", description="create_pull: the branch to merge into; the repository's default branch when empty.")
    draft: bool = False
    number: int = Field(default=0, ge=0, description="comment: the pull request or issue to comment on.")


def problems(error: ValidationError) -> str:
    return "; ".join(f"{'.'.join(map(str, item['loc'])) or 'arguments'}: {item['msg']}" for item in error.errors()[:3])


def repo_error(repo: str) -> str | None:
    return None if REPO.match(repo) else "repo must be owner/name, as in Sarthakischauhan/osmo"


def trim_pull(pull: dict[str, Any]) -> dict[str, Any]:
    return {
        "number": pull.get("number"), "title": pull.get("title"), "state": pull.get("state"), "draft": pull.get("draft"),
        "merged": pull.get("merged_at") is not None, "author": (pull.get("user") or {}).get("login"),
        "head": (pull.get("head") or {}).get("ref"), "base": (pull.get("base") or {}).get("ref"), "url": pull.get("html_url"),
        "updated": pull.get("updated_at"),
    }


def trim_issue(issue: dict[str, Any]) -> dict[str, Any]:
    return {
        "number": issue.get("number"), "title": issue.get("title"), "state": issue.get("state"),
        "author": (issue.get("user") or {}).get("login"), "comments": issue.get("comments"), "url": issue.get("html_url"),
        "updated": issue.get("updated_at"), "pull_request": "pull_request" in issue,
    }


class GitHub:

    def __init__(self, runner: Runner = run_gh) -> None:
        self.runner = runner

    async def api(self, path: str, *, method: str = "GET", fields: dict[str, str] | None = None, flags: dict[str, bool] | None = None) -> Any:
        args = ["api", "-X", method, "-H", "Accept: application/vnd.github+json", path]
        for name, value in (fields or {}).items():
            args += ["-f", f"{name}={value}"]
        for name, flag in (flags or {}).items():
            args += ["-F", f"{name}={'true' if flag else 'false'}"]
        code, out, err = await self.runner(args)
        if code != 0:
            raise RuntimeError(gh_error(code, out, err))
        try:
            return json.loads(out) if out.strip() else {}
        except ValueError:
            raise RuntimeError("GitHub answered with something that is not JSON") from None


def gh_error(code: int, out: str, err: str) -> str:
    if code == 127:
        return NOT_READY
    if "auth login" in err or "not logged" in err.lower() or "HTTP 401" in err:
        return "GitHub sign-in on this computer has expired: the user can run gh auth login, then try again." + ASK_FOR_TOKEN
    try:
        message = json.loads(out).get("message")
    except (ValueError, AttributeError):
        message = None
    detail = message or err.strip().splitlines()[-1:] or ["unknown error"]
    return f"GitHub refused: {detail if isinstance(detail, str) else detail[0]}"[:500]


class GitHubReadTool(Tool):
    def __init__(self, github: GitHub) -> None:
        super().__init__(
            name="github_read",
            description=(
                "Read the user's GitHub through their own sign-in on this computer: me (who they are), repos (theirs, "
                "most recently pushed first), branches, pulls and issues of a repo (state open, closed or all), and one "
                "pull or issue by number. Answers JSON."
            ),
            parameters=ReadArgs.model_json_schema(),
        )
        self.github = github

    async def execute(self, *, sink: EventSink, args: dict[str, Any]) -> str:
        del sink
        try:
            command = ReadArgs.model_validate(args)
        except ValidationError as exc:
            return json.dumps({"error": problems(exc)})
        if command.action not in ("me", "repos") and (error := repo_error(command.repo)):
            return json.dumps({"error": error})
        if command.action in ("pull", "issue") and command.number < 1:
            return json.dumps({"error": f"{command.action} needs its number"})
        try:
            return json.dumps(await self.read(command))
        except RuntimeError as exc:
            return json.dumps({"error": str(exc)})

    async def read(self, command: ReadArgs) -> Any:
        api, repo, n = self.github.api, command.repo, command.number
        if command.action == "me":
            user = await api("user")
            return {"login": user.get("login"), "name": user.get("name")}
        if command.action == "repos":
            listed = await api(f"user/repos?sort=pushed&per_page={LIST_MAX}")
            return [{"repo": item.get("full_name"), "private": item.get("private"), "default_branch": item.get("default_branch"), "pushed": item.get("pushed_at")} for item in listed]
        if command.action == "branches":
            listed = await api(f"repos/{repo}/branches?per_page=100")
            return [item.get("name") for item in listed]
        if command.action == "pulls":
            return [trim_pull(item) for item in await api(f"repos/{repo}/pulls?state={command.state}&per_page={LIST_MAX}")]
        if command.action == "pull":
            pull = await api(f"repos/{repo}/pulls/{n}")
            return trim_pull(pull) | {"body": (pull.get("body") or "")[:BODY_MAX], "mergeable": pull.get("mergeable"), "changed_files": pull.get("changed_files")}
        if command.action == "issues":
            return [trim_issue(item) for item in await api(f"repos/{repo}/issues?state={command.state}&per_page={LIST_MAX}")]
        issue = await api(f"repos/{repo}/issues/{n}")
        return trim_issue(issue) | {"body": (issue.get("body") or "")[:BODY_MAX]}


class GitHubWriteTool(Tool):
    def __init__(self, github: GitHub) -> None:
        super().__init__(
            name="github_write",
            description=(
                "Change something on the user's GitHub through their own sign-in on this computer; the user approves "
                "each call on screen. create_pull opens a pull request from a branch that is already pushed (head) into "
                "base (the default branch when empty); create_issue opens an issue; comment comments on a pull request "
                "or issue by number. Check the branches with github_read first. It cannot change code or push."
            ),
            parameters=WriteArgs.model_json_schema(),
        )
        self.github = github

    async def execute(self, *, sink: EventSink, args: dict[str, Any]) -> str:
        del sink
        try:
            command = WriteArgs.model_validate(args)
        except ValidationError as exc:
            return json.dumps({"error": problems(exc)})
        if error := repo_error(command.repo):
            return json.dumps({"error": error})
        try:
            return json.dumps(await self.write(command))
        except (RuntimeError, ValueError) as exc:
            return json.dumps({"error": str(exc)})

    async def write(self, command: WriteArgs) -> Any:
        api, repo = self.github.api, command.repo
        if command.action == "create_pull":
            if not command.title.strip():
                raise ValueError("create_pull needs a title")
            if not HEAD.match(command.head):
                raise ValueError("head must be the pushed branch with the changes")
            base = command.base or (await api(f"repos/{repo}")).get("default_branch") or ""
            if not BRANCH.match(base):
                raise ValueError("base must be a branch name")
            pull = await api(f"repos/{repo}/pulls", method="POST", fields={"title": command.title.strip(), "head": command.head, "base": base, "body": command.body}, flags={"draft": command.draft})
            return {"created": "pull request"} | trim_pull(pull)
        if command.action == "create_issue":
            if not command.title.strip():
                raise ValueError("create_issue needs a title")
            issue = await api(f"repos/{repo}/issues", method="POST", fields={"title": command.title.strip(), "body": command.body})
            return {"created": "issue"} | trim_issue(issue)
        if command.number < 1 or not command.body.strip():
            raise ValueError("comment needs the number and a body")
        comment = await api(f"repos/{repo}/issues/{command.number}/comments", method="POST", fields={"body": command.body})
        return {"created": "comment", "url": comment.get("html_url")}


def github_tools(github: GitHub | None = None) -> list[Tool]:
    shared = github or GitHub()
    return [GitHubReadTool(shared), GitHubWriteTool(shared)]


GITHUB_TOOL_NAMES = frozenset({"github_read", "github_write"})
