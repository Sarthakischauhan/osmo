"""Acting on a control through macOS Accessibility instead of the pointer, the way screen readers and Vimac-style
tools do: press a button, focus a field and put text into it, by the control the last look found.

screen.py's `read` remembers the controls of the look it returns (`remember`), and input.py asks here first when a
click or typing names one (`ref` and `look` in the request). That is faster than moving the pointer (no travel, no
pointer events to wait for), still works when another window covers part of the control, and never steals the
user's pointer. Anything that cannot be done this way returns None, and input.py falls back to the pointer at the
control's centre, as before.

Only the latest look's controls are kept, in this process (desktop_worker.py keeps it running), and only for the app
that was in front in it: a ref from an older look, or for another app, is refused and goes to the pointer, which
checks the app in front itself. Nothing here reads or writes anything but the control named.
"""
import time

# The look whose controls can be acted on: its token, the app's pid, and {element id: (AXUIElement, role)}.
LAST = {'look': None, 'pid': None, 'handles': {}}

# Controls whose own action is a press: a click on them is AXPress (a right click is AXShowMenu).
PRESS_ROLES = {
    'AXButton', 'AXMenuButton', 'AXPopUpButton', 'AXCheckBox', 'AXRadioButton', 'AXDisclosureTriangle', 'AXLink',
    'AXTab', 'AXTabButton', 'AXMenuItem', 'AXMenuBarItem', 'AXToolbarButton', 'AXDockItem',
}
# Text inputs: a click on them is focusing them, and typing into them can be done by inserting the text.
TEXT_ROLES = {'AXTextField', 'AXTextArea', 'AXSearchField', 'AXComboBox'}
# How long a focus change may take to show before it counts as failed.
FOCUS_WAIT_S = 0.05


def remember(look, pid, handles):
    """The controls of a new look (screen.py); the ones of every earlier look are let go."""
    LAST['look'], LAST['pid'], LAST['handles'] = look, pid, handles


def forget():
    LAST['look'], LAST['pid'], LAST['handles'] = None, None, {}


def target(request):
    """The (element, role) the request names, when it names one of the latest look's controls, else None."""
    ref, look = request.get('ref'), request.get('look')
    if not ref or not look or look != LAST['look']:
        return None
    expect = request.get('expect')
    if expect is not None and LAST['pid'] is not None and int(expect.get('pid', 0)) != int(LAST['pid']):
        return None
    return LAST['handles'].get(ref)


def _ax():
    import ApplicationServices

    return ApplicationServices


def _ok(error):
    return error == _ax().kAXErrorSuccess


def _value(element, name):
    ax = _ax()
    error, value = ax.AXUIElementCopyAttributeValue(element, name, None)
    return value if error == ax.kAXErrorSuccess else None


def _focus(element):
    """Focus `element`; whether it took focus."""
    if not _ok(_ax().AXUIElementSetAttributeValue(element, 'AXFocused', True)):
        return False
    deadline = time.monotonic() + FOCUS_WAIT_S
    while True:
        if _value(element, 'AXFocused') is True:
            return True
        if time.monotonic() >= deadline:
            # Some apps take the focus without reporting it right away: the set itself succeeded.
            return True
        time.sleep(0.01)


def click(request):
    """Do the click the request asks for through Accessibility. 'accessibility' when done, None to use the pointer."""
    found = target(request)
    if found is None:
        return None
    element, role = found
    ax = _ax()
    if request.get('button') == 'right':
        return 'accessibility' if _ok(ax.AXUIElementPerformAction(element, 'AXShowMenu')) else None
    if role in PRESS_ROLES:
        return 'accessibility' if _ok(ax.AXUIElementPerformAction(element, 'AXPress')) else None
    if role in TEXT_ROLES:
        return 'accessibility' if _focus(element) else None
    # A cell, a row, an image or a piece of text: what a click on it does is the app's, so the pointer does it.
    return None


def type_text(request):
    """Put the request's text into the field it names, at the caret (replacing a selection), the way typing would:
    'accessibility' when the field now holds it, None to type it key by key instead."""
    found = target(request)
    if found is None:
        return None
    element, role = found
    if role not in TEXT_ROLES:
        return None
    text = request['text']
    before = _value(element, 'AXValue')
    if not _focus(element):
        return None
    if not _ok(_ax().AXUIElementSetAttributeValue(element, 'AXSelectedText', text)):
        return None
    after = _value(element, 'AXValue')
    # Done once the field changed. An app that ignores the insert leaves it as it was, and gets keystrokes instead;
    # one that changed it differently (a field that formats a phone number) must not get the text a second time.
    if isinstance(after, str) and after != before:
        return 'accessibility'
    return None
