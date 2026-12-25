"""Widget prop schemas, mirroring packages/osmo-widgets/src/schema.ts.

Every render_widget / update_widget call is validated here before anything is
sent to the browser, so a bad tool call never breaks the canvas.

The canvas tools: render_widget and update_widget.

They are core_harness Tools run inside harness runs. Each validated widget is
kept on the process-wide `WidgetBoard` (so a later tap or update can find it)
and announced as an `osmo.widget` sink event whose payload is the Osmo wire
event the voice bridge forwards to the browser.
"""

from __future__ import annotations

import json
import math
import uuid
from collections import OrderedDict
from typing import Annotated, Any, Literal, Union

from core_harness import EventSink, Tool
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    HttpUrl,
    StringConstraints,
    TypeAdapter,
    ValidationError,
    field_validator,
)

from symphony_server.protocol import RenderedWidget, WidgetRender, WidgetUpdate


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class WidgetButton(_Strict):
    id: str = Field(min_length=1, max_length=64)
    label: str = Field(min_length=1, max_length=80)


# A card image may travel inline as base64 (a data: URL); any other image must be a web URL.
DataImageUrl = Annotated[str, StringConstraints(pattern=r"^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$")]


class CardProps(_Strict):
    title: str = Field(min_length=1, max_length=120)
    body: str = Field(max_length=4000)
    image: HttpUrl | DataImageUrl | None = None
    art: Literal["sun", "moon", "cloud", "rain", "snow", "storm", "wind", "stars"] | None = None
    actions: list[WidgetButton] | None = Field(default=None, max_length=4)


class Choice(_Strict):
    id: str = Field(min_length=1, max_length=64)
    label: str = Field(min_length=1, max_length=120)
    detail: str | None = Field(default=None, max_length=60)


class OptionsProps(_Strict):
    prompt: str = Field(min_length=1, max_length=200)
    choices: list[Choice] = Field(min_length=1, max_length=8)


class Point(_Strict):
    x: str = Field(max_length=40)
    y: float

    @field_validator("y")
    @classmethod
    def _finite(cls, value: float) -> float:
        if not math.isfinite(value):
            raise ValueError("y must be finite")
        return value


class Series(_Strict):
    name: str = Field(min_length=1, max_length=60)
    points: list[Point] = Field(min_length=1, max_length=400)


class ChartProps(_Strict):
    """line, bar and area draw every series against the x labels of the longest one; pie is a donut with one slice
    per point of the first series (zero and below are left out). `unit` goes with every value ("$" before it)."""

    kind: Literal["line", "bar", "area", "pie"]
    title: str | None = Field(default=None, min_length=1, max_length=80)
    unit: str | None = Field(default=None, min_length=1, max_length=12)
    series: list[Series] = Field(min_length=1, max_length=5)


class HtmlProps(_Strict):
    html: str = Field(min_length=1, max_length=100_000)
    title: str | None = Field(default=None, min_length=1, max_length=80)
    # The ids the frame may send back (osmo.action / data-osmo-action); a tap on any other id is dropped.
    actions: list[WidgetButton] | None = Field(default=None, max_length=8)


# A share of the page's viewport, across or down (0 to 1).
Fraction = Annotated[float, Field(ge=0, le=1, allow_inf_nan=False)]


class PageBox(_Strict):
    """An element's box on the page, as fractions of the viewport."""

    x: Fraction
    y: Fraction
    w: Fraction
    h: Fraction


class BrowserAgent(_Strict):
    """What the agent just did in its browser, for the widget to draw over the page: where (`x`, `y`, or the `box`
    of the element typed into), what (`label`) and what was typed (`text`; never a secret, which the agent cannot
    type). `seq` counts the browser's actions, so a new one replays its click ripple."""

    kind: Literal["click", "type", "scroll", "key", "open", "hover"]
    seq: int = Field(ge=0)
    x: Fraction | None = None
    y: Fraction | None = None
    box: PageBox | None = None
    label: str | None = Field(default=None, max_length=120)
    text: str | None = Field(default=None, max_length=200)


class BrowserTab(_Strict):
    """One of the agent browser's tabs, for the widget's tab strip (`active`: the one it shows)."""

    id: int = Field(ge=1)
    title: str = Field(max_length=80)
    url: str
    active: bool


class BrowserDialog(_Strict):
    """A confirm or prompt the page opened that waits for the agent (or the user)."""

    kind: Literal["confirm", "prompt"]
    message: str = Field(max_length=300)


class BrowserBlock(_Strict):
    """A bot check or block the site put in the agent's way: what it is (`kind`), whose it is (`by`), a plain `reason`,
    and whether the agent is waiting for the user to get past it (`waiting`, after browser_handoff)."""

    kind: Literal["challenge", "captcha", "blocked"]
    by: str = Field(min_length=1, max_length=60)
    reason: str = Field(min_length=1, max_length=200)
    waiting: bool = False


class BrowserSaveLogin(_Strict):
    """An offer to save the login the user just signed in with (`id` answers it): the site and user name only."""

    id: str = Field(min_length=1, max_length=40)
    host: str = Field(min_length=1, max_length=253)
    username: str = Field(max_length=200)
    update: bool = False


class BrowserProps(_Strict):
    """The agent browser: `frame` is the latest screencast frame, `url` the page it shows, `rule` the user's
    site rule for that page (allow, ask or deny), `control` who drives it (the user after Take over), `agent`
    the agent's last action on the page, `tabs` its tabs when it has more than one, and `dialog` a confirm or
    prompt the page is waiting on, `block` a bot check or block page in the agent's way."""

    status: Literal["live", "ended"]
    url: str | None = None
    frame: DataImageUrl | None = None
    rule: Literal["allow", "ask", "deny"] | None = None
    control: Literal["agent", "user"] | None = None
    agent: BrowserAgent | None = None
    tabs: list[BrowserTab] | None = None
    dialog: BrowserDialog | None = None
    block: BrowserBlock | None = None
    save_login: BrowserSaveLogin | None = None


class AgendaItem(_Strict):
    time: str = Field(min_length=1, max_length=20)
    title: str = Field(min_length=1, max_length=200)
    state: Literal["past", "now", "upcoming"] = "upcoming"
    # A short tag on the right (e.g. "done", "now", "automation").
    tag: str | None = Field(default=None, max_length=24)


class AgendaFooter(_Strict):
    label: str = Field(min_length=1, max_length=40)
    value: str = Field(min_length=1, max_length=120)
    detail: str | None = Field(default=None, max_length=60)


class AgendaProps(_Strict):
    """A day (or a few) of the local calendar, drawn by calendar_events with show=true (calendar.py)."""

    title: str = Field(min_length=1, max_length=80)
    subtitle: str | None = Field(default=None, max_length=80)
    items: list[AgendaItem] = Field(max_length=40)
    footer: AgendaFooter | None = None


class CardWidget(_Strict):
    type: Literal["card"]
    props: CardProps


class OptionsWidget(_Strict):
    type: Literal["options"]
    props: OptionsProps


class ChartWidget(_Strict):
    type: Literal["chart"]
    props: ChartProps


class HtmlWidget(_Strict):
    type: Literal["html"]
    props: HtmlProps


class AgendaWidget(_Strict):
    type: Literal["agenda"]
    props: AgendaProps


class BrowserWidget(_Strict):
    type: Literal["browser"]
    props: BrowserProps


Widget = Annotated[
    Union[CardWidget, OptionsWidget, ChartWidget, HtmlWidget, BrowserWidget, AgendaWidget],
    Field(discriminator="type"),
]
widget_adapter: TypeAdapter[Widget] = TypeAdapter(Widget)


def widget_props(widget: Widget) -> dict[str, Any]:
    return widget.props.model_dump(mode="json", exclude_none=True)


def describe_widget(widget: Widget) -> str:
    """One line telling the model what is now on screen (the `shown` result)."""
    if isinstance(widget, CardWidget):
        buttons = widget.props.actions
        return f'card "{widget.props.title}"' + (f" with {len(buttons)} buttons" if buttons else "")
    if isinstance(widget, OptionsWidget):
        listed = "; ".join(f"{i + 1}. {c.label}" for i, c in enumerate(widget.props.choices))
        return f'options "{widget.props.prompt}", {len(widget.props.choices)} choices: {listed}'
    if isinstance(widget, ChartWidget):
        chart = widget.props
        named = f'{chart.kind} chart "{chart.title}"' if chart.title else f"{chart.kind} chart"
        if chart.kind == "pie":
            return f"{named}, {chart.series[0].name}, {len(chart.series[0].points)} slices"
        names = ", ".join(s.name for s in chart.series)
        return f"{named}, {names}, {len(chart.series[0].points)} points"
    if isinstance(widget, BrowserWidget):
        return "agent browser"
    if isinstance(widget, AgendaWidget):
        return f'agenda "{widget.props.title}" with {len(widget.props.items)} items'

    named = f'interactive html widget "{widget.props.title}"' if widget.props.title else "interactive html widget"
    return f"{named} with {len(widget.props.actions)} actions" if widget.props.actions else named


RENDER_WIDGET_PARAMETERS: dict[str, Any] = {
    "type": "object",
    "properties": {
        "type": {"type": "string", "enum": ["card", "options", "chart", "html"]},
        "props": {
            "type": "object",
            "description": (
                "card: {title, body (markdown), image?, art?: sun|moon|cloud|rain|snow|storm|wind|stars, actions?: [{id,label}]}; "
                "options: {prompt, choices: [{id,label,detail?}]}; "
                "chart: {kind: 'line'|'bar'|'area'|'pie', title?, unit? (e.g. '$', '%', 'kWh'), series: [{name, points: [{x, y}]}]} "
                "(animated; line for trends over time, area for a trend with volume, bar to compare values or for "
                "negatives, pie for parts of a whole: one slice per point of the first series, sizes above zero; "
                "up to 5 series of up to 400 points, x is a short label); "
                "html: {html, title?, actions?: [{id,label}]} (a self-contained document in a sandboxed iframe with no network, "
                "shown under a header bar with title, reload, zoom and fullscreen; inline CSS/JS only, no remote resources, "
                "images only as data: URLs). The Osmo UI kit is already loaded (Geist look, dark/light follows the app): "
                "write short semantic HTML with its classes instead of inline CSS: "
                "card, stat (with .label and .value children), grid, row, table, badge (green|amber|red|blue), kbd, "
                "button (primary), input, tabs (children with aria-selected), list, empty, progress (a span child with a width), muted, mono. "
                "Use green, amber and red only for semantic status, and keep controls labelled and keyboard reachable. "
                "To let the user answer, declare actions and mark elements with data-osmo-action=\"<id>\" "
                "(optional data-osmo-value), or call osmo.action(id, value) from script; a form with data-osmo-action "
                "sends its fields as JSON. Undeclared ids are ignored.)"
            ),
        },
    },
    "required": ["type", "props"],
}

UPDATE_WIDGET_PARAMETERS: dict[str, Any] = {
    "type": "object",
    "properties": {
        "id": {"type": "string", "description": "id returned by render_widget"},
        "patch": {"type": "object", "description": "props to replace on that widget"},
    },
    "required": ["id", "patch"],
}


# Sink event carrying a `widget.render` or `widget.update` wire event.
OSMO_WIDGET = "osmo.widget"
# Sink event carrying a fenced markdown code block to append to the assistant message.
# Widgets remembered for taps and updates (LRU across all sessions).
WIDGETS_MAX = 512


class WidgetBoard:
    """Every widget shown recently, by id. Ids are unique across sessions: the browser keeps
    earlier widgets on screen when a new session starts."""

    def __init__(self, max_widgets: int = WIDGETS_MAX) -> None:
        self.max_widgets = max_widgets
        self.widgets: OrderedDict[str, Widget] = OrderedDict()
        # Widgets the user already answered: a widget takes one answer, so a replayed or forged tap is dropped.
        self.answered: set[str] = set()

    def get(self, widget_id: str) -> Widget | None:
        """The widget shown as `widget_id`, if it is still remembered."""
        return self.widgets.get(widget_id)

    def answer(self, widget_id: str) -> bool:
        """Record the user's answer to `widget_id`; False when it was already answered (or is unknown)."""
        if widget_id not in self.widgets or widget_id in self.answered:
            return False
        self.answered.add(widget_id)
        return True

    def add(self, widget: Widget) -> str:
        # A fresh uuid per render: unique within and across sessions, so an update can only
        # reach its own widget.
        widget_id = f"w-{uuid.uuid4().hex}"
        self.put(widget_id, widget)
        return widget_id

    def put(self, widget_id: str, widget: Widget) -> None:
        """Remember `widget` as `widget_id`, forgetting the oldest past `max_widgets`."""
        self.widgets[widget_id] = widget
        self.widgets.move_to_end(widget_id)
        while len(self.widgets) > self.max_widgets:
            forgotten, _ = self.widgets.popitem(last=False)
            self.answered.discard(forgotten)


def render_event(board: WidgetBoard, widget: Widget) -> WidgetRender:
    """Put `widget` on the board; the event that shows it on the canvas."""
    widget_id = board.add(widget)
    return WidgetRender(widget=RenderedWidget(id=widget_id, type=widget.type, props=widget_props(widget)))


async def show(board: WidgetBoard, sink: EventSink, widget: Widget) -> str:
    """Put `widget` on the board and the canvas; returns the tool result for the model."""
    event = render_event(board, widget)
    await sink.emit(OSMO_WIDGET, event.model_dump(mode="json"))
    return json.dumps({"shown": describe_widget(widget), "id": event.widget.id})


def compact_errors(exc: ValidationError) -> str:
    return "; ".join(f"{'.'.join(str(part) for part in err['loc'])}: {err['msg']}" for err in exc.errors()[:5])


class RenderWidgetTool(Tool):
    def __init__(self, board: WidgetBoard) -> None:
        super().__init__(
            name="render_widget",
            description="Show a widget on the user's canvas. Returns what is now shown.",
            parameters=RENDER_WIDGET_PARAMETERS,
        )
        self.board = board

    async def execute(self, *, sink: EventSink, args: dict[str, Any]) -> str:
        try:
            widget = widget_adapter.validate_python({"type": args.get("type"), "props": args.get("props")})
        except ValidationError as exc:
            return json.dumps({"shown": None, "error": f"invalid widget, nothing shown: {compact_errors(exc)}"})
        return await show(self.board, sink, widget)


class UpdateWidgetTool(Tool):
    def __init__(self, board: WidgetBoard) -> None:
        super().__init__(
            name="update_widget",
            description="Change props of a widget already on the canvas.",
            parameters=UPDATE_WIDGET_PARAMETERS,
        )
        self.board = board

    async def execute(self, *, sink: EventSink, args: dict[str, Any]) -> str:
        widget_id = str(args.get("id", ""))
        patch = args.get("patch")
        current = self.board.get(widget_id)
        if current is None or not isinstance(patch, dict):
            return json.dumps({"error": f"no widget {widget_id!r} on screen or patch is not an object"})
        try:
            widget = widget_adapter.validate_python({"type": current.type, "props": {**widget_props(current), **patch}})
        except ValidationError as exc:
            return json.dumps({"error": f"invalid patch, widget unchanged: {compact_errors(exc)}"})
        self.board.put(widget_id, widget)
        props = widget_props(widget)
        event = WidgetUpdate(id=widget_id, patch={key: props.get(key) for key in patch})
        await sink.emit(OSMO_WIDGET, event.model_dump(mode="json"))
        return json.dumps({"shown": f"updated {describe_widget(widget)}", "id": widget_id})
