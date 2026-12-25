from __future__ import annotations

import math
import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from functools import reduce
from operator import add
from typing import NamedTuple
from xml.parsers import expat

CHARS_MAX = 32_000
ELEMENTS_MAX = 600
DEPTH_MAX = 32
POINTS_MAX = 60_000
ANIMATIONS_MAX = 80
FILTERED_MAX = 12

SHAPES = frozenset({"path", "rect", "circle", "ellipse", "line", "polyline", "polygon"})
GRADIENTS = frozenset({"linearGradient", "radialGradient"})
FILTER_STEPS = frozenset({"feGaussianBlur", "feDropShadow", "feMerge", "feMergeNode"})
ANIMATIONS = frozenset({"animate", "animateTransform", "animateMotion", "set"})
KEPT_ASIDE = frozenset({"defs", "symbol", "clipPath", "filter", *GRADIENTS})
KNOWN = frozenset({"svg", "g", "use", "text", "tspan", "stop", "mpath", "title", "desc", *KEPT_ASIDE, *SHAPES, *FILTER_STEPS, *ANIMATIONS})
INSTEAD = {
    "style": "put fill, stroke and the rest on the elements, and animate with <animate>",
    "script": "animate with <animate>, <animateTransform> or <animateMotion>",
    "foreignObject": "use <text>",
    "image": "draw it with shapes",
    "mask": "use <clipPath>, or a gradient with stop-opacity",
    "pattern": "repeat a shape with <use>",
    "marker": "draw the arrowhead as a <path>",
    "textPath": "use straight <text>",
}
POINTS_PER_SEGMENT = {"C": (6, 24), "S": (4, 24), "Q": (4, 24), "T": (2, 24), "A": (7, 56), "H": (1, 1), "V": (1, 1), "M": (2, 1), "L": (2, 1)}
CURVE_POINTS = 65
NUMBER = re.compile(r"[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?")
COMMAND = re.compile(r"([MLHVCSQTA])([^MLHVCSQTAZ]*)", re.IGNORECASE)
OFFSET = re.compile(r"\s*[+-]?[\d.]+(?:ms|s|min)?\s*")
LOCAL_URL = re.compile(r"""url\(\s*["']?#([^"')\s]+)["']?\s*\)""")


class Weight(NamedTuple):
    elements: int = 0
    points: int = 0
    animations: int = 0
    filtered: int = 0

    def plus(self, other: Weight) -> Weight:
        return Weight(*map(add, self, other))


@dataclass
class Element:
    tag: str
    attrs: Mapping[str, str]
    parent: Element | None
    children: list[Element] = field(default_factory=list)
    text: str = ""


@dataclass(frozen=True)
class SvgCode:
    code: str
    title: str | None


def check_svg(code: str) -> SvgCode:
    code = code.strip()
    if len(code) > CHARS_MAX:
        raise ValueError(f"at most {CHARS_MAX} characters of SVG code")
    root = _read(code)
    if root.tag != "svg":
        raise ValueError("the code must be one <svg> element")
    if not _has_size(root.attrs):
        raise ValueError('<svg> needs a viewBox, such as viewBox="0 0 400 300"')
    elements = _walk(root)
    by_id = {element.attrs["id"]: element for element in reversed(elements) if "id" in element.attrs}
    for element in elements:
        _check(element, by_id)
    if not any(element.tag in SHAPES or element.tag in ("text", "use") for element in _shown(root)):
        raise ValueError("nothing in it is drawn: add shapes outside <defs>")
    weight = _weigh(root, by_id, {})
    if weight.elements > ELEMENTS_MAX:
        raise ValueError(f"at most {ELEMENTS_MAX} elements, counting what each <use> draws")
    if weight.points > POINTS_MAX:
        raise ValueError("too many curves; draw it with fewer, simpler paths")
    if weight.animations > ANIMATIONS_MAX:
        raise ValueError(f"at most {ANIMATIONS_MAX} animations")
    if weight.filtered > FILTERED_MAX:
        raise ValueError(f"at most {FILTERED_MAX} elements with a filter; put the filter on a <g>")
    title = next((child.text for child in root.children if child.tag == "title"), "")
    return SvgCode(code=code, title=" ".join(title.split()) or None)


def _read(code: str) -> Element:
    parser = expat.ParserCreate("utf-8")
    open_elements: list[Element] = []
    roots: list[Element] = []
    count = 0

    def start(tag: str, attrs: dict[str, str]) -> None:
        nonlocal count
        count += 1
        if count > ELEMENTS_MAX:
            raise ValueError(f"at most {ELEMENTS_MAX} elements")
        if len(open_elements) >= DEPTH_MAX:
            raise ValueError(f"elements nest at most {DEPTH_MAX} deep")
        parent = open_elements[-1] if open_elements else None
        element = Element(tag, attrs, parent)
        (parent.children if parent else roots).append(element)
        open_elements.append(element)

    def end(_: str) -> None:
        open_elements.pop()

    def text(data: str) -> None:
        open_elements[-1].text += data

    def refuse(*_: object) -> None:
        raise ValueError("no DOCTYPE, entities or processing instructions: only the <svg> element")

    parser.StartElementHandler = start
    parser.EndElementHandler = end
    parser.CharacterDataHandler = text
    parser.StartDoctypeDeclHandler = refuse
    parser.ProcessingInstructionHandler = refuse
    try:
        parser.Parse(code, True)
    except expat.ExpatError as exc:
        raise ValueError(f"the SVG code is not well formed: {exc}") from exc
    return roots[0]


def _walk(element: Element) -> list[Element]:
    return [element, *(found for child in element.children for found in _walk(child))]


def _shown(element: Element) -> list[Element]:
    if element.tag in KEPT_ASIDE:
        return []
    return [element, *(found for child in element.children for found in _shown(child))]


def _numbers(text: str) -> list[float]:
    return [value for value in map(float, NUMBER.findall(text)) if math.isfinite(value)]


def _has_size(attrs: Mapping[str, str]) -> bool:
    box = _numbers(attrs.get("viewBox", ""))
    size = box[2:] if len(box) == 4 else [*_numbers(attrs.get("width", ""))[:1], *_numbers(attrs.get("height", ""))[:1]]
    return len(size) == 2 and min(size) > 0


def _link(attrs: Mapping[str, str]) -> str | None:
    return attrs.get("href", attrs.get("xlink:href"))


def _check(element: Element, by_id: Mapping[str, Element]) -> None:
    tag, parent = element.tag, element.parent
    if tag not in KNOWN or (tag == "svg" and parent is not None):
        raise ValueError(f"<{tag}> is not drawn here; {INSTEAD.get(tag, 'use the elements this tool lists')}")
    if tag in ANIMATIONS and parent is not None and parent.tag in (*GRADIENTS, "stop", *FILTER_STEPS, "filter", "tspan"):
        raise ValueError(f"<{tag}> inside <{parent.tag}> does not play; animate the shape that uses it")
    for name, value in element.attrs.items():
        if name.lower().startswith("on"):
            raise ValueError(f"{name} does nothing here; a drawing cannot be clicked or run code")
        if "url(" in value and value.count("url(") != len(LOCAL_URL.findall(value)):
            raise ValueError(f"{name} can only use url(#id) from the same drawing")
        for used in LOCAL_URL.findall(value):
            _known(used, by_id)
    link = _link(element.attrs)
    if link is not None:
        if not link.startswith("#"):
            raise ValueError("href can only point inside the drawing (#id)")
        _known(link[1:], by_id)
    if tag in ANIMATIONS:
        _check_timing(element)
    if element.attrs.get("clipPathUnits") == "objectBoundingBox":
        raise ValueError("a clipPath uses the drawing's own units (no clipPathUnits)")


def _known(name: str, by_id: Mapping[str, Element]) -> None:
    if name not in by_id:
        raise ValueError(f"#{name} is used but nothing in the drawing has that id")


def _check_timing(element: Element) -> None:
    begin = element.attrs.get("begin")
    if begin is not None and not OFFSET.fullmatch(begin):
        raise ValueError(f'begin="{begin[:40]}" does not play; give a time such as begin="0.5s"')
    if element.tag != "set" and not OFFSET.fullmatch(element.attrs.get("dur", "")):
        raise ValueError(f'<{element.tag}> needs a dur such as dur="2s"')


def _path_points(data: str) -> int:
    total = 0
    for command, values in COMMAND.findall(data):
        size, points = POINTS_PER_SEGMENT[command.upper()]
        total += math.ceil(len(NUMBER.findall(values)) / size) * points
    return total


def _points(element: Element) -> int:
    if element.tag in ("path", "animateMotion"):
        return _path_points(element.attrs.get("d", element.attrs.get("path", "")))
    if element.tag in ("polyline", "polygon"):
        return len(NUMBER.findall(element.attrs.get("points", ""))) // 2 + 1
    return CURVE_POINTS if element.tag in SHAPES else 0


def _weigh(element: Element, by_id: Mapping[str, Element], known: dict[str, Weight]) -> Weight:
    filtered = "filter" in element.attrs or "filter" in element.attrs.get("style", "")
    own = Weight(1, _points(element), int(element.tag in ANIMATIONS), int(filtered))
    if element.tag in ("use", "mpath"):
        name = (_link(element.attrs) or "")[1:]
        if name in by_id and name not in known:
            known[name] = Weight()
            known[name] = _weigh(by_id[name], by_id, known)
        own = own.plus(known.get(name, Weight()))
    return reduce(Weight.plus, (_weigh(child, by_id, known) for child in element.children), own)
