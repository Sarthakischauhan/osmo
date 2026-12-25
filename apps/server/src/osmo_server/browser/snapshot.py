"""The page's DOM in one CDP call (`DOMSnapshot.captureSnapshot`), joined to its accessibility tree by backend node id.

The accessibility tree says what each control is (role, name, state); the DOM snapshot adds what the tree leaves out,
for every node at once: its tag and attributes (a password field, a card number's `autocomplete`), whether a field
holds text (never the text itself) and where it is laid out. browser-use builds its page state the same way. Before,
each text field cost its own `DOM.describeNode` and each box its own `DOM.getBoxModel`: one round trip per control,
which on a long form added up to most of a look.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

# Input `autocomplete` tokens of secrets (besides type=password), and what the agent is told they are.
SENSITIVE_AUTOCOMPLETE = {
    "current-password": "password",
    "new-password": "password",
    "one-time-code": "one-time code",
    "cc-number": "card",
    "cc-csc": "card",
    "cc-exp": "card",
    "cc-exp-month": "card",
    "cc-exp-year": "card",
}


@dataclass
class NodeFacts:
    """What the DOM snapshot knows of one node: its tag, its attributes, whether it holds typed text, and its box in
    CSS pixels relative to the viewport (left, top, width, height), None when it is not laid out."""

    tag: str
    attributes: dict[str, str] = field(default_factory=dict)
    filled: bool = False
    box: tuple[float, float, float, float] | None = None

    def sensitive(self) -> str | None:
        """What secret the node holds ("password", "one-time code", "card"), or None."""
        if self.tag == "INPUT" and self.attributes.get("type", "").lower() == "password":
            return "password"
        tokens = self.attributes.get("autocomplete", "").lower().split()
        return next((SENSITIVE_AUTOCOMPLETE[token] for token in tokens if token in SENSITIVE_AUTOCOMPLETE), None)


@dataclass
class DomFacts:
    """The main document's nodes by backend node id, and its viewport in CSS pixels (None when unknown)."""

    nodes: dict[int, NodeFacts]
    viewport: tuple[float, float] | None = None

    def of(self, ref: int) -> NodeFacts | None:
        return self.nodes.get(ref)


def parse_snapshot(snapshot: dict[str, Any], metrics: dict[str, Any] | None = None) -> DomFacts:
    """The facts of the main document's nodes from a `DOMSnapshot.captureSnapshot` reply. `metrics` (Page.getLayoutMetrics)
    turns layout boxes, which the snapshot gives in document coordinates and device pixels, into the viewport's CSS
    pixels; without it boxes are left out. Frames other than the main document are skipped: their boxes are in their
    own coordinates, and the accessibility tree read with them is the main frame's."""
    strings: list[str] = snapshot.get("strings") or []
    documents = snapshot.get("documents") or []
    if not documents:
        return DomFacts({})
    document = documents[0]

    def text(index: Any) -> str:
        return strings[index] if isinstance(index, int) and 0 <= index < len(strings) else ""

    nodes = document.get("nodes") or {}
    backend_ids: list[int] = nodes.get("backendNodeId") or []
    names: list[int] = nodes.get("nodeName") or []
    attribute_lists: list[list[int]] = nodes.get("attributes") or []
    filled_nodes = rare_strings(nodes.get("inputValue"), strings)
    facts: dict[int, NodeFacts] = {}
    by_index: dict[int, NodeFacts] = {}
    for index, backend_id in enumerate(backend_ids):
        flat = attribute_lists[index] if index < len(attribute_lists) else []
        attributes = {text(flat[i]).lower(): text(flat[i + 1]) for i in range(0, len(flat) - 1, 2)}
        node = NodeFacts(tag=text(names[index]).upper() if index < len(names) else "", attributes=attributes, filled=bool(filled_nodes.get(index)))
        facts[backend_id] = node
        by_index[index] = node
    viewport = None
    scale, scroll = layout_scale(document, metrics)
    if scale is not None:
        layout = document.get("layout") or {}
        for node_index, bounds in zip(layout.get("nodeIndex") or [], layout.get("bounds") or [], strict=False):
            laid_out = by_index.get(node_index)
            if laid_out is None or len(bounds) != 4:
                continue
            x, y, w, h = (float(value) / scale for value in bounds)
            laid_out.box = (x - scroll[0], y - scroll[1], w, h)
        viewport = css_viewport(metrics)
    return DomFacts(facts, viewport)


def rare_strings(data: Any, strings: list[str]) -> dict[int, str]:
    """A snapshot's RareStringData ({index: [...], value: [...]}) as {node index: string}."""
    if not isinstance(data, dict):
        return {}
    out: dict[int, str] = {}
    for index, value in zip(data.get("index") or [], data.get("value") or [], strict=False):
        if isinstance(value, int) and 0 <= value < len(strings):
            out[index] = strings[value]
    return out


def css_viewport(metrics: dict[str, Any] | None) -> tuple[float, float] | None:
    """The layout viewport in CSS pixels, from Page.getLayoutMetrics."""
    viewport = (metrics or {}).get("cssLayoutViewport") or {}
    width, height = viewport.get("clientWidth"), viewport.get("clientHeight")
    if isinstance(width, (int, float)) and isinstance(height, (int, float)) and width > 0 and height > 0:
        return float(width), float(height)
    return None


def layout_scale(document: dict[str, Any], metrics: dict[str, Any] | None) -> tuple[float | None, tuple[float, float]]:
    """How many snapshot units make one CSS pixel (the device pixel ratio, read off the two content widths), and the
    page's scroll position in CSS pixels. (None, ...) when the metrics do not say."""
    if not metrics:
        return None, (0.0, 0.0)
    content = metrics.get("cssContentSize") or {}
    css_width = content.get("width")
    snapshot_width = document.get("contentWidth")
    scale = 1.0
    if isinstance(css_width, (int, float)) and css_width > 0 and isinstance(snapshot_width, (int, float)) and snapshot_width > 0:
        scale = float(snapshot_width) / float(css_width)
    # Round to the ratios screens have (1, 1.25, 1.5, 2, 3): the two widths are rounded differently.
    scale = max(0.25, round(scale * 4) / 4)
    visual = metrics.get("cssVisualViewport") or {}
    layout = metrics.get("cssLayoutViewport") or {}
    page_x = visual.get("pageX", layout.get("pageX", 0)) or 0
    page_y = visual.get("pageY", layout.get("pageY", 0)) or 0
    return scale, (float(page_x), float(page_y))
