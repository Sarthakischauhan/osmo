"""One bounded input operation. No shell commands, eval, or arbitrary script execution.

`open` launches an app by name through NSWorkspace; `expect` refuses input aimed at an app no longer in front.

A click or typing that names a control of the latest look (`ref` and `look`, from screen.py) is done through
Accessibility first (ax.py: press the button, focus the field, insert the text), with no pointer travel and no
keystrokes; the result says so (`via`). When that cannot be done it falls back to the pointer and the keyboard.

`run(request)` does one operation and returns its result. Run as a script it reads one request from stdin and prints
the result; desktop-worker.py imports it instead, so pyautogui and AppKit load once for every action rather than once
per action (a fresh Python process per click cost most of a second on a Mac)."""
import json
import signal
import sys


class Refused(Exception):
    """The operation was not done; the message is for the server (and the agent)."""


_pyautogui = None


def gui():
    """pyautogui, imported on first use and set up for every operation."""
    global _pyautogui
    if _pyautogui is None:
        import pyautogui

        pyautogui.PAUSE = 0.005
        _pyautogui = pyautogui
    # Every operation starts with the failsafe on: a key chord turns it off while it releases its modifiers.
    _pyautogui.FAILSAFE = True  # moving the pointer to a screen corner also aborts input
    return _pyautogui


def front_app():
    """The app in front (macOS), or None where that cannot be read."""
    try:
        from AppKit import NSWorkspace
    except ImportError:
        return None
    return NSWorkspace.sharedWorkspace().frontmostApplication()


def accessibility(action, request):
    """The click or typing done through Accessibility ('accessibility'), or None to use the pointer and keyboard.
    Only in the desktop worker, which keeps the latest look's controls; a script run has none."""
    if not request.get('ref'):
        return None
    try:
        import ax
    except ImportError:
        return None
    try:
        return ax.click(request) if action == 'click' else ax.type_text(request)
    except Exception:  # noqa: BLE001 - any Accessibility failure falls back to the pointer, which reports its own
        return None


def run(request):
    action = request['action']
    # `expect`: the app the server last saw in front. If another app came forward since (the user switched windows),
    # the action is not done: it was aimed at a screen that is no longer there.
    expected = request.get('expect')
    if expected is not None:
        front = front_app()
        if front is not None and int(front.processIdentifier()) != int(expected['pid']):
            raise Refused(f"The screen changed: {front.localizedName()} is in front now. Look again before acting.")

    if action == 'open':
        # Launch or bring forward an app by its name, through the system (no shell).
        from AppKit import NSWorkspace
        if not NSWorkspace.sharedWorkspace().launchApplication_(request['app']):
            raise Refused(f"No app called {request['app']}")
        return {'ok': True}
    if action in ('click', 'type'):
        done = accessibility(action, request)
        if done is not None:
            return {'ok': True, 'via': done}
    pyautogui = gui()
    if action == 'click':
        bounds = request['bounds']
        x = bounds['x'] + round(request['x'] * (bounds['width'] - 1))
        y = bounds['y'] + round(request['y'] * (bounds['height'] - 1))
        pyautogui.click(x, y, button=request.get('button', 'left'))
    elif action == 'type':
        # A single character at a time keeps failsafe checks active during long input.
        for char in request['text']:
            if char in ('\n', '\t'):
                pyautogui.press('enter' if char == '\n' else 'tab')
            else:
                pyautogui.write(char)
    elif action == 'key':
        try:
            pyautogui.hotkey(*request['keys'])
        finally:
            # Release modifiers even if a stop/failsafe interrupts a chord.
            pyautogui.FAILSAFE = False
            for key in reversed(request['keys']):
                pyautogui.keyUp(key, _pause=False)
    elif action == 'scroll':
        pyautogui.scroll(request['amount'])
    else:
        raise ValueError('Unsupported input action')
    return {'ok': True}


def stop(_signal, _frame):
    raise KeyboardInterrupt('Computer support stopped')


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, stop)
    try:
        result = run(json.load(sys.stdin))
    except Refused as refused:
        sys.exit(str(refused))
    print(json.dumps(result))
