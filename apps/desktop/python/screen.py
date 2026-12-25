"""What is on the screen, read from macOS Accessibility: the app in front and the controls of its focused window.

Read-only: no input, no shell, nothing written (the one thing it sets is the `AXManualAccessibility` flag below, which
only makes an app answer Accessibility). Prints one JSON object:
  {"app": {"name", "bundle", "pid"}, "window": str, "elements": [...], "truncated": bool, "ms": int, "look": str}
desktop-worker.py imports `read` instead of running this script, so AppKit loads once for every look.
Each element: {"id": "e<n>", "role", "label", "value"?, "rect": [x, y, w, h] as 0..1 of the primary display,
"enabled", "focused"}. Its `id` is only good for this one observation (`look`): the server names it when it acts, and
input.py presses or fills it through Accessibility (ax.py) when it can, else clicks its rect; either way only while the
same app is still in front (input.py's `expect`).

Fast, after the screen readers and the accessibility-driven agents (Vimac, Vercel's agent-desktop): every attribute a
control needs comes in one Accessibility call (`AXUIElementCopyMultipleAttributeValues`) instead of one call each,
and the part of a window that is off the screen (the rest of a long page, rows scrolled away) is not walked at all.
Chromium browsers and Electron apps build their web content's tree only once something asks for it: the first look
at one sets `AXManualAccessibility`, so the page's links, buttons and fields are read like any other app's.
"""
import json
import secrets
import sys
import time

from AppKit import NSScreen, NSWorkspace
from ApplicationServices import (
    AXIsProcessTrusted,
    AXUIElementCopyAttributeValue,
    AXUIElementCreateApplication,
    AXUIElementSetAttributeValue,
    AXValueGetValue,
    kAXErrorSuccess,
    kAXValueCGPointType,
    kAXValueCGSizeType,
)

import ax

try:  # Every attribute of an element in one Accessibility call; one call per attribute where it is missing.
    from ApplicationServices import AXUIElementCopyMultipleAttributeValues, AXValueGetType, AXValueGetTypeID, kAXValueAXErrorType
    from CoreFoundation import CFGetTypeID
except ImportError:  # pragma: no cover - older pyobjc
    AXUIElementCopyMultipleAttributeValues = None

# Bounds on one observation, so a huge window (a long web page, a big table) never stalls the agent.
MAX_ELEMENTS = 250
MAX_VISITED = 4000
MAX_DEPTH = 40
BUDGET_S = 1.5
TEXT_MAX = 120
# After waking a Chromium or Electron app's web accessibility, how long its tree takes to appear.
WAKE_S = 0.25

# Roles worth acting on or reading. Static text is kept for context (a label, a heading, a message).
ROLES = {
    'AXButton', 'AXMenuButton', 'AXPopUpButton', 'AXCheckBox', 'AXRadioButton', 'AXDisclosureTriangle',
    'AXTextField', 'AXTextArea', 'AXSearchField', 'AXComboBox', 'AXSlider', 'AXIncrementor',
    'AXLink', 'AXTab', 'AXTabButton', 'AXMenuItem', 'AXMenuBarItem', 'AXCell', 'AXRow',
    'AXStaticText', 'AXImage', 'AXHeading', 'AXToolbarButton', 'AXDockItem',
}
# Inputs are kept even without a label: an empty text field is still where to type.
INPUTS = {'AXTextField', 'AXTextArea', 'AXSearchField', 'AXComboBox'}
# What every element is read for (one call), and what a control is read for besides (a second call).
WALK = ('AXRole', 'AXPosition', 'AXSize', 'AXChildren')
DETAIL = ('AXTitle', 'AXDescription', 'AXPlaceholderValue', 'AXHelp', 'AXValue', 'AXEnabled', 'AXFocused')
# The apps whose web accessibility was already woken (by pid): each is asked once.
WOKEN = set()


def attribute(element, name):
    error, value = AXUIElementCopyAttributeValue(element, name, None)
    return value if error == kAXErrorSuccess else None


def missing(value):
    """Whether a value from a multiple-attribute read stands for an attribute the element does not have."""
    try:
        return CFGetTypeID(value) == AXValueGetTypeID() and AXValueGetType(value) == kAXValueAXErrorType
    except Exception:  # noqa: BLE001 - not a CF object: an ordinary value
        return False


def attributes(element, names):
    """{name: value} for `names` of `element`, None for each it does not have, in one call where pyobjc allows."""
    if AXUIElementCopyMultipleAttributeValues is not None:
        error, values = AXUIElementCopyMultipleAttributeValues(element, list(names), 0, None)
        if error == kAXErrorSuccess and values is not None and len(values) == len(names):
            return {name: (None if value is None or missing(value) else value) for name, value in zip(names, values)}
    return {name: attribute(element, name) for name in names}


def text(value):
    if value is None:
        return ''
    if not isinstance(value, str):
        return ''
    return ' '.join(value.split())[:TEXT_MAX]


def box(position, size):
    if position is None or size is None:
        return None
    ok_point, point = AXValueGetValue(position, kAXValueCGPointType, None)
    ok_size, extent = AXValueGetValue(size, kAXValueCGSizeType, None)
    if not ok_point or not ok_size or extent.width <= 1 or extent.height <= 1:
        return None
    return point.x, point.y, extent.width, extent.height


def rect(element):
    return box(attribute(element, 'AXPosition'), attribute(element, 'AXSize'))


def wake(app, pid):
    """Ask a Chromium browser or an Electron app for its web content's accessibility tree (other apps ignore it).
    Whether this look should give the tree a moment to appear."""
    if pid in WOKEN:
        return False
    WOKEN.add(pid)
    return AXUIElementSetAttributeValue(app, 'AXManualAccessibility', True) == kAXErrorSuccess


def read():
    """The front app and the controls of its focused window, as one JSON-ready dict."""
    started = time.monotonic()
    if not AXIsProcessTrusted():
        raise SystemExit('Allow Osmo in System Settings → Privacy & Security → Accessibility, then try again.')
    front = NSWorkspace.sharedWorkspace().frontmostApplication()
    if front is None:
        raise SystemExit('No app is in front')
    pid = int(front.processIdentifier())
    screen = NSScreen.screens()[0].frame()
    width, height = float(screen.size.width), float(screen.size.height)
    app = AXUIElementCreateApplication(pid)
    if wake(app, pid):
        time.sleep(WAKE_S)
    window = attribute(app, 'AXFocusedWindow') or attribute(app, 'AXMainWindow')
    elements = []
    handles = {}
    truncated = False
    visited = 0
    stack = [(window, 0)] if window is not None else []
    while stack:
        if len(elements) >= MAX_ELEMENTS or visited >= MAX_VISITED or time.monotonic() - started > BUDGET_S:
            truncated = True
            break
        element, depth = stack.pop()
        visited += 1
        walk = attributes(element, WALK)
        role = text(walk['AXRole'])
        bounds = box(walk['AXPosition'], walk['AXSize'])
        # Only what is on the primary display: the pointer clicks there. An element with no box may hold some.
        on_screen = bounds is None or (
            bounds[0] + bounds[2] > 0 and bounds[1] + bounds[3] > 0 and bounds[0] < width and bounds[1] < height
        )
        if role in ROLES and bounds is not None and on_screen:
            x, y, w, h = bounds
            detail = attributes(element, DETAIL)
            value = detail['AXValue']
            label = (text(detail['AXTitle']) or text(detail['AXDescription'])
                     or text(detail['AXPlaceholderValue']) or text(detail['AXHelp']))
            shown = text(value) if isinstance(value, str) else ''
            if role == 'AXStaticText' and not label:
                label, shown = shown, ''
            if label or shown or role in INPUTS:
                item_id = f'e{len(elements) + 1}'
                item = {
                    'id': item_id,
                    'role': role.removeprefix('AX'),
                    'label': label,
                    'rect': [round(max(0.0, x / width), 4), round(max(0.0, y / height), 4),
                             round(min(w, width) / width, 4), round(min(h, height) / height, 4)],
                    'enabled': detail['AXEnabled'] is not False,
                    'focused': detail['AXFocused'] is True,
                }
                if shown:
                    item['value'] = shown
                elements.append(item)
                handles[item_id] = (element, role)
        # What lies wholly off the screen (the rest of a long page, rows scrolled away) is not walked: nothing in it
        # can be seen or clicked, and on a big page it is most of the tree.
        if depth < MAX_DEPTH and (on_screen or depth == 0):
            children = walk['AXChildren'] or []
            # Reversed onto the stack, so elements come out in reading order.
            stack.extend((child, depth + 1) for child in reversed(list(children)))
    look = secrets.token_hex(8)
    ax.remember(look, pid, handles)
    return {
        'app': {'name': text(front.localizedName()), 'bundle': text(front.bundleIdentifier()), 'pid': pid},
        'window': text(attribute(window, 'AXTitle')) if window is not None else '',
        'elements': elements,
        'truncated': truncated,
        'ms': round((time.monotonic() - started) * 1000),
        'look': look,
    }


def main():
    print(json.dumps(read()))


if __name__ == '__main__':
    try:
        main()
    except SystemExit:
        raise
    except Exception as exc:  # noqa: BLE001 - one line for the server, never a traceback with screen contents
        sys.exit(f'Could not read the screen: {type(exc).__name__}')
