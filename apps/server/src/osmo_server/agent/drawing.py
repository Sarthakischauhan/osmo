"""Drawing on the user's screen: the agent shows something without touching it.

`screen_draw` asks the desktop app's overlay (packages/action-overlay) to draw one annotation over whatever is on the
screen: the cursor flying to a point with a speech bubble, a ring or underline round a region, an arrow, a sketch, a
drawing the agent writes itself as SVG code (checked in svg_code.py), or a diagram or chart laid over the page. Each one draws itself on, stays a few seconds and fades.
Nothing is clicked or typed and no screenshot is taken, so a call is one quick request with no look after it, and the
agent's next screenshot never shows its own drawing (the desktop app takes the overlay off the screen for it).

The models mirror the overlay's contract (`Annotation` in packages/action-overlay/src/types.ts) and its limits
(`parseAnnotation` in desktop.ts): coordinates are 0..1 of the screen, like click x, y from `observe`, and are held to
it; text is cleaned and cut; long chart series are thinned. What the overlay would silently drop (an unknown field,
an edge to a node that is not there, a rect with no area) is refused here instead, so the agent learns what it drew.

It is a tool of its own rather than an action of the computer tool: the computer tool acts and then looks, and every
call is a step of the pilot's; a drawing does neither, and its nested shapes would crowd that tool's flat arguments.
A drawing needs computer support on, like the computer tool, and respects the run that holds the screen: another run's
drawings are refused while it works (two runs talking over each other on the screen help no one), but a drawing does
not claim the screen, since it never moves the mouse.
"""

from __future__ import annotations

import json
import math
import re
from collections.abc import Callable
from typing import Annotated, Any, Literal, Union

from core_harness import Tool
from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    TypeAdapter,
    ValidationError,
    field_validator,
    model_validator,
)

from osmo_server.agent.computer import NOT_ENABLED, SCREEN_BUSY, Desktops
from osmo_server.agent.link import RUN_ID, RUN_THREAD
from osmo_server.agent.svg_code import CHARS_MAX, check_svg

# The overlay's limits (ANNOTATION_LIMITS in packages/action-overlay/src/desktop.ts).
LABEL_MAX = 120
NODE_LABEL_MAX = 48
STROKES_MAX = 24
POINTS_PER_STROKE_MAX = 400
TOTAL_POINTS_MAX = 2400
DRAWING_HEIGHT_MIN = 0.02
NODES_MAX = 16
EDGES_MAX = 32
SERIES_MAX = 5
CHART_POINTS = 48
HOLD_MIN_MS = 1000
HOLD_MAX_MS = 30_000
# What the desktop app takes of one annotation, as JSON (ANNOTATION_MAX_BYTES in apps/desktop/src/policy.js).
ANNOTATION_MAX_BYTES = 64 * 1024
# Coordinates go to the desktop app to this many decimals: a tenth of a pixel on a 5K screen, and a sketch stays small.
PRECISION = 4
MIN_SIZE = 0.002
MIN_ARROW = 0.005
CONTROL = re.compile(r"[\x00-\x1f\x7f]+")

# Why the desktop app did not show a drawing (overlay.annotate in apps/desktop/src/overlay.js), for the agent.
NOT_SHOWN = {
    "overlay_off": "the user switched off agent drawings on screen (Osmo menu, Show agent actions on screen); explain in words",
    "computer_support_off": NOT_ENABLED,
    "overlay_unavailable": "the desktop app's overlay is not ready; explain in words",
}


def _unit(value: float) -> float:
    return round(min(max(value, 0.0), 1.0), PRECISION)


def _clean(value: str, limit: int) -> str:
    """As the overlay draws it: control characters as spaces, trimmed, at most `limit` characters."""
    return CONTROL.sub(" ", value).strip()[:limit]


def _required(limit: int) -> Callable[[str], str]:
    def check(value: str) -> str:
        cleaned = _clean(value, limit)
        if not cleaned:
            raise ValueError("must not be empty")
        return cleaned

    return check


def _optional(limit: int) -> Callable[[str | None], str | None]:
    return lambda value: (_clean(value, limit) or None) if value is not None else None


def _hold(value: Any) -> int:
    if isinstance(value, bool) or not isinstance(value, int | float) or not math.isfinite(value):
        raise ValueError("holdMs must be a number of milliseconds")
    return round(min(max(value, HOLD_MIN_MS), HOLD_MAX_MS))


Unit = Annotated[float, Field(allow_inf_nan=False), AfterValidator(_unit)]
Finite = Annotated[float, Field(allow_inf_nan=False)]
Label = Annotated[str | None, AfterValidator(_optional(LABEL_MAX))]
HoldMs = Annotated[int | None, BeforeValidator(lambda value: None if value is None else _hold(value))]
Accent = Literal["indigo", "amber", "green", "red", "white"]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Point(_Strict):
    x: Unit
    y: Unit


class Rect(_Strict):
    """A region, 0..1 of the screen from its top left; held to the screen, and refused when nothing of it is left."""

    x: Unit
    y: Unit
    w: Finite
    h: Finite

    @model_validator(mode="after")
    def _on_screen(self) -> Rect:
        self.w = round(min(1 - self.x, max(0.0, self.w)), PRECISION)
        self.h = round(min(1 - self.y, max(0.0, self.h)), PRECISION)
        if self.w <= MIN_SIZE or self.h <= MIN_SIZE:
            raise ValueError("rect has no area on screen (x, y, w, h are fractions of the screen, 0..1)")
        return self


class PointAnnotation(_Strict):
    kind: Literal["point"]
    x: Unit
    y: Unit
    label: Label = None
    holdMs: HoldMs = None


class HighlightAnnotation(_Strict):
    kind: Literal["highlight"]
    rect: Rect
    shape: Literal["box", "circle", "underline", "window"] | None = None
    label: Label = None
    accent: Accent | None = None
    holdMs: HoldMs = None


class ArrowAnnotation(_Strict):
    kind: Literal["arrow"]
    start: Point = Field(alias="from")
    to: Point
    label: Label = None
    accent: Accent | None = None
    holdMs: HoldMs = None

    @model_validator(mode="after")
    def _long_enough(self) -> ArrowAnnotation:
        if math.hypot(self.to.x - self.start.x, self.to.y - self.start.y) < MIN_ARROW:
            raise ValueError("from and to are the same place")
        return self


Stroke = Annotated[list[Point], Field(min_length=2, max_length=POINTS_PER_STROKE_MAX)]


class SketchAnnotation(_Strict):
    kind: Literal["sketch"]
    strokes: list[Stroke] = Field(min_length=1, max_length=STROKES_MAX)
    label: Label = None
    accent: Accent | None = None
    holdMs: HoldMs = None

    @field_validator("strokes")
    @classmethod
    def _total(cls, strokes: list[list[Point]]) -> list[list[Point]]:
        if sum(len(stroke) for stroke in strokes) > TOTAL_POINTS_MAX:
            raise ValueError(f"at most {TOTAL_POINTS_MAX} points in all")
        return strokes


class SvgAnnotation(_Strict):
    kind: Literal["svg"]
    code: Annotated[str, AfterValidator(lambda code: check_svg(code).code)]
    at: Point | None = None
    anchor: tuple[Finite, Finite] | None = None
    height: Annotated[float, Field(ge=DRAWING_HEIGHT_MIN, le=1)] | None = None
    rect: Rect | None = None
    label: Label = None
    holdMs: HoldMs = None

    @model_validator(mode="after")
    def _one_place(self) -> SvgAnnotation:
        if self.rect is not None and (self.at is not None or self.anchor is not None or self.height is not None):
            raise ValueError("give either rect, or at with anchor and height, not both")
        return self


class DiagramNode(_Strict):
    id: Annotated[str, AfterValidator(_required(64))]
    label: Annotated[str, AfterValidator(_required(NODE_LABEL_MAX))]
    shape: Literal["box", "pill", "diamond", "circle"] | None = None
    accent: Accent | None = None


class DiagramEdge(_Strict):
    start: Annotated[str, AfterValidator(_required(64))] = Field(alias="from")
    to: Annotated[str, AfterValidator(_required(64))]
    label: Annotated[str | None, AfterValidator(_optional(32))] = None


class DiagramAnnotation(_Strict):
    kind: Literal["diagram"]
    nodes: list[DiagramNode] = Field(min_length=1, max_length=NODES_MAX)
    edges: list[DiagramEdge] = Field(default_factory=list, max_length=EDGES_MAX)
    direction: Literal["right", "down"] | None = None
    title: Label = None
    rect: Rect | None = None
    holdMs: HoldMs = None

    @model_validator(mode="after")
    def _connected(self) -> DiagramAnnotation:
        ids = [node.id for node in self.nodes]
        if len(set(ids)) != len(ids):
            raise ValueError("node ids must be unique")
        for edge in self.edges:
            if edge.start not in ids or edge.to not in ids:
                raise ValueError(f"edge {edge.start} -> {edge.to} names a node that is not in nodes")
            if edge.start == edge.to:
                raise ValueError(f"edge {edge.start} -> {edge.to} goes nowhere")
        return self


def _category(value: Any) -> Any:
    """A chart's x as text: a year or a count given as a number reads the same."""
    if isinstance(value, int | float) and not isinstance(value, bool) and math.isfinite(value):
        return str(int(value)) if float(value).is_integer() else str(value)
    return value


class ChartPoint(_Strict):
    x: Annotated[str, BeforeValidator(_category), AfterValidator(lambda value: _clean(value, 40))] = ""
    y: Finite


class ChartSeries(_Strict):
    name: Annotated[str, AfterValidator(_required(60))]
    points: list[ChartPoint] = Field(min_length=1, max_length=400)


def thin(points: list[ChartPoint], limit: int = CHART_POINTS) -> list[ChartPoint]:
    """At most `limit` evenly spaced points, the first and last kept (the overlay's own `thin`)."""
    if len(points) <= limit:
        return points
    return [points[round(i * (len(points) - 1) / (limit - 1))] for i in range(limit)]


class ChartAnnotation(_Strict):
    kind: Literal["chart"]
    chart: Literal["bar", "line", "pie"]
    series: list[ChartSeries] = Field(min_length=1, max_length=SERIES_MAX)
    title: Label = None
    unit: Annotated[str | None, AfterValidator(_optional(12))] = None
    rect: Rect | None = None
    holdMs: HoldMs = None

    @field_validator("series")
    @classmethod
    def _thinned(cls, series: list[ChartSeries]) -> list[ChartSeries]:
        return [line.model_copy(update={"points": thin(line.points)}) for line in series]


Annotation = Annotated[
    Union[PointAnnotation, HighlightAnnotation, ArrowAnnotation, SketchAnnotation, SvgAnnotation, DiagramAnnotation, ChartAnnotation],
    Field(discriminator="kind"),
]
annotation_adapter: TypeAdapter[Annotation] = TypeAdapter(Annotation)


def annotation_payload(annotation: Annotation) -> dict[str, Any]:
    """The annotation as the desktop app takes it (`{action: "annotate", annotation}`): the contract's field names."""
    payload: dict[str, Any] = annotation.model_dump(mode="json", by_alias=True, exclude_none=True)
    return payload


def _count(n: int, noun: str) -> str:
    return f"{n} {noun}" if n == 1 else f"{n} {noun}s"


def describe(annotation: Annotation) -> str:
    """What was drawn, in a few words, for the agent."""
    if isinstance(annotation, PointAnnotation):
        return f"pointed at {annotation.label}" if annotation.label else f"pointed at ({annotation.x}, {annotation.y})"
    if isinstance(annotation, HighlightAnnotation):
        verb = {"circle": "circled", "underline": "underlined", "window": "framed"}.get(annotation.shape or "", "boxed")
        return f"{verb} {annotation.label or 'the region'}"
    if isinstance(annotation, ArrowAnnotation):
        return f"drew an arrow ({annotation.label})" if annotation.label else "drew an arrow"
    if isinstance(annotation, SketchAnnotation):
        return f"sketched {_count(len(annotation.strokes), 'stroke')}"
    if isinstance(annotation, SvgAnnotation):
        return f"drew {annotation.label or check_svg(annotation.code).title or 'the picture'}"
    if isinstance(annotation, DiagramAnnotation):
        return f"drew a diagram with {_count(len(annotation.nodes), 'node')} and {_count(len(annotation.edges), 'edge')}"
    names = ", ".join(line.name for line in annotation.series)
    return f"drew a {annotation.chart} chart of {names}"


def _errors(exc: ValidationError) -> str:
    return "; ".join(f"{'.'.join(map(str, error['loc'])) or 'arguments'}: {error['msg']}" for error in exc.errors()[:3])


_POINT = {"type": "object", "properties": {"x": {"type": "number"}, "y": {"type": "number"}}, "required": ["x", "y"]}
_RECT = {
    "type": "object",
    "properties": {"x": {"type": "number"}, "y": {"type": "number"}, "w": {"type": "number"}, "h": {"type": "number"}},
    "required": ["x", "y", "w", "h"],
    "description": "A region: x, y its top left, w, h its size, all fractions of the screen (0..1), as observe gives.",
}
_ACCENT = {"type": "string", "enum": ["indigo", "amber", "green", "red", "white"], "description": "indigo (default), amber (careful), green (good), red (wrong), white (plain)."}
PARAMETERS: dict[str, Any] = {
    "type": "object",
    "properties": {
        "kind": {
            "type": "string",
            "enum": ["point", "highlight", "arrow", "sketch", "svg", "diagram", "chart"],
            "description": (
                "point {x, y, label}: the cursor flies to x, y and says label in a bubble. "
                "highlight {rect, shape: box|circle|underline|window, label, accent}: rings, underlines or frames a region. "
                "arrow {from, to, label, accent}: a curved arrow from one point to another, label at its tail. "
                "sketch {strokes: [[{x, y}, ...], ...], label, accent}: freehand lines, traced in order. "
                "svg {code, at, anchor, height | rect, label}: anything you can picture, as SVG code you write: an object, a character, a scene, a cutaway with names, a route; it can move. "
                "diagram {nodes: [{id, label, shape: box|pill|diamond|circle}], edges: [{from, to, label}], direction: right|down, title, rect}: a flow, laid out for you. "
                "chart {chart: bar|line|pie, series: [{name, points: [{x, y}]}], title, unit, rect}: numbers over the page."
            ),
        },
        "x": {"type": "number", "description": "point: 0..1 of the screen's width."},
        "y": {"type": "number", "description": "point: 0..1 of the screen's height."},
        "label": {"type": "string", "description": f"A few words the user sees (at most {LABEL_MAX} characters)."},
        "rect": _RECT,
        "shape": {"type": "string", "enum": ["box", "circle", "underline", "window"]},
        "from": _POINT,
        "to": _POINT,
        "strokes": {"type": "array", "items": {"type": "array", "items": _POINT}},
        "code": {"type": "string", "description": "svg: one whole <svg viewBox=\"...\">...</svg> element."},
        "at": {**_POINT, "description": "svg: the place on the screen (0..1) where anchor lands. Default: the middle."},
        "anchor": {
            "type": "array",
            "items": {"type": "number"},
            "minItems": 2,
            "maxItems": 2,
            "description": "svg: [x, y] in viewBox units, the part of the drawing that goes exactly at `at` (a fingertip, a cat's feet, a rocket's base). Default: its middle.",
        },
        "height": {"type": "number", "description": f"svg: how tall the drawing is, as a fraction of the screen's height ({DRAWING_HEIGHT_MIN}..1, default 0.4)."},
        "nodes": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"id": {"type": "string"}, "label": {"type": "string"}, "shape": {"type": "string", "enum": ["box", "pill", "diamond", "circle"]}, "accent": _ACCENT},
                "required": ["id", "label"],
            },
            "description": f"diagram: at most {NODES_MAX}; labels of at most {NODE_LABEL_MAX} characters. pill for a start or end, diamond for a decision.",
        },
        "edges": {
            "type": "array",
            "items": {"type": "object", "properties": {"from": {"type": "string"}, "to": {"type": "string"}, "label": {"type": "string"}}, "required": ["from", "to"]},
            "description": "diagram: node id to node id.",
        },
        "direction": {"type": "string", "enum": ["right", "down"]},
        "title": {"type": "string"},
        "chart": {"type": "string", "enum": ["bar", "line", "pie"]},
        "series": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"name": {"type": "string"}, "points": {"type": "array", "items": {"type": "object", "properties": {"x": {"type": "string"}, "y": {"type": "number"}}, "required": ["y"]}}},
                "required": ["name", "points"],
            },
            "description": f"chart: at most {SERIES_MAX} series; a long one is thinned to {CHART_POINTS} points.",
        },
        "unit": {"type": "string", "description": "chart: the values' unit, short (\"$\", \"ms\")."},
        "accent": _ACCENT,
        "holdMs": {"type": "number", "description": f"How long it stays before it fades, {HOLD_MIN_MS}..{HOLD_MAX_MS} ms (a default per kind)."},
    },
    "required": ["kind"],
}

DESCRIPTION = """Draw on the user's real screen, over whatever is there, to show or explain something (only when computer support is on). Nothing is clicked or typed, and each drawing fades after a few seconds.
Coordinates are fractions of the screen (0..1), the same as observe's click targets. One drawing per call; draw them in the order you explain.

# Drawing with SVG code (kind svg)
When no other kind shows it, or a real picture would explain or delight more, write the SVG yourself: be specific and imaginative. Draw the thing itself (the router with its lights, the bowl with its egg, a cat sitting on the window), not a labelled box. It is drawn on stroke by stroke, then its animations play while it stays.
- Build it from layered, filled shapes, back to front, with gradients for volume, a highlight, a darker side and rounded strokes. A dozen to sixty elements is usually plenty; keep it under {chars} characters.
- Elements: g, defs, use, symbol, path, rect, circle, ellipse, line, polyline, polygon, text, tspan, linearGradient, radialGradient, clipPath, and filter with feGaussianBlur, feMerge or feDropShadow for a glow or a shadow. Put styling in attributes: there is no <style>, script, image, mask, pattern or marker.
- Motion: animate, animateTransform, animateMotion (with mpath) and set, with times in seconds and repeatCount="indefinite" for a loop. One or two living details (steam, a blink, a flame, a plane on its route) are better than everything moving. animateTransform replaces the element's own transform, so put it on a <g> of its own.
- It sits over the user's screen, so leave the background empty (or draw a board with rounded corners behind text), keep 5% free round the edge, and use colors that read on light and dark. Text of at least 1/25 of the viewBox height, in few words.
- Place it so it does not hide what it is about: with at and anchor, a part of the drawing touches the exact spot; otherwise use empty space.
- If it is refused, fix what the error names and draw it again once.""".format(chars=CHARS_MAX)


class ScreenDrawTool(Tool):
    """The agent's pen on the user's screen (see the module docstring)."""

    def __init__(self, desktops: Desktops) -> None:
        super().__init__(name="screen_draw", description=DESCRIPTION, parameters=PARAMETERS)
        self.desktops = desktops

    async def execute(self, *, sink: Any, args: dict[str, Any]) -> str:
        del sink
        try:
            annotation = annotation_adapter.validate_python(args)
        except ValidationError as exc:
            return json.dumps({"error": f"nothing drawn: {_errors(exc)}"})
        payload = annotation_payload(annotation)
        if len(json.dumps(payload, separators=(",", ":")).encode()) > ANNOTATION_MAX_BYTES:
            return json.dumps({"error": "nothing drawn: too large; use fewer points or shorter paths"})
        desktop = self.desktops.get(RUN_THREAD.get())
        if desktop is None:
            return json.dumps({"error": NOT_ENABLED})
        # Another run working on the screen keeps it: no drawing over its steps. A drawing does not take the screen.
        if (holder := self.desktops.holder) is not None and holder != RUN_ID.get():
            return json.dumps({"error": SCREEN_BUSY.format(holder=holder)})
        try:
            result = await desktop.request({"action": "annotate", "annotation": payload})
        except RuntimeError as exc:
            if "Unsupported desktop action" in str(exc):
                return json.dumps({"error": "This Osmo desktop app cannot draw on the screen yet; explain in words."})
            return json.dumps({"error": str(exc)})
        if result.get("shown") is True:
            return json.dumps({"drawn": describe(annotation)})
        reason = result.get("reason")
        return json.dumps({"not_shown": NOT_SHOWN.get(reason, "the desktop app did not show it") if isinstance(reason, str) else "the desktop app did not show it"})
