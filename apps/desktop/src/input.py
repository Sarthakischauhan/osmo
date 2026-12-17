"""One bounded input operation. No shell commands, eval, or arbitrary script execution.

`open` launches an app by name through NSWorkspace; `expect` refuses input aimed at an app no longer in front."""
import json
import sys
import signal

import pyautogui

pyautogui.FAILSAFE = True  # moving the pointer to a screen corner also aborts input
pyautogui.PAUSE = 0.005
def stop(_signal, _frame):
    raise KeyboardInterrupt('Computer support stopped')

signal.signal(signal.SIGTERM, stop)
request = json.load(sys.stdin)
action = request['action']


def front_app():
    """The app in front (macOS), or None where that cannot be read."""
    try:
        from AppKit import NSWorkspace
    except ImportError:
        return None
    return NSWorkspace.sharedWorkspace().frontmostApplication()


# `expect`: the app the server last saw in front. If another app came forward since (the user switched windows),
# the action is not done: it was aimed at a screen that is no longer there.
expected = request.get('expect')
if expected is not None:
    front = front_app()
    if front is not None and int(front.processIdentifier()) != int(expected['pid']):
        sys.exit(f"The screen changed: {front.localizedName()} is in front now. Look again before acting.")

if action == 'open':
    # Launch or bring forward an app by its name, through the system (no shell).
    from AppKit import NSWorkspace
    if not NSWorkspace.sharedWorkspace().launchApplication_(request['app']):
        sys.exit(f"No app called {request['app']}")
elif action == 'click':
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
print(json.dumps({'ok': True}))
