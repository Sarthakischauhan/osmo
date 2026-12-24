"""The desktop's Python, kept running: one process answers every look (screen.py) and every input (input.py).

Spawning a fresh Python for each action meant importing pyautogui and pyobjc (AppKit, Quartz, ApplicationServices)
each time, most of a second on a Mac, and the pilot does a look, an action and another look per step. This process
imports them once and then answers one request per line on stdin with one line on stdout:

  in:  {"id": 7, "script": "input" | "screen", "payload": {...}}
  out: {"id": 7, "result": {...}}  or  {"id": 7, "error": "one line for the server"}

Only those two scripts' own operations run here: no shell, no eval. The app kills the process to stop computer
support (and starts a new one on the next action), so a stop still cuts input off mid-way as it did before.
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import input as desktop_input  # noqa: E402 - the scripts beside this file


def screen_read():
    # Imported on the first look: AppKit and ApplicationServices exist only on macOS.
    import screen

    return screen.read()


def answer(request):
    script = request.get('script')
    payload = request.get('payload') or {}
    if script == 'input':
        return desktop_input.run(payload)
    if script == 'screen':
        return screen_read()
    raise ValueError('Unknown desktop script')


def reply(message):
    sys.stdout.write(json.dumps(message) + '\n')
    sys.stdout.flush()


def warm():
    """Load pyautogui and AppKit now, before the first request, so no action waits for them."""
    try:
        desktop_input.gui()
    except Exception:  # noqa: BLE001 - the request that needs it says why
        pass
    try:
        import screen  # noqa: F401
    except Exception:  # noqa: BLE001 - not macOS, or pyobjc missing: the first look says so
        pass


def main():
    warm()
    for line in sys.stdin:
        if not line.strip():
            continue
        try:
            request = json.loads(line)
        except ValueError:
            reply({'id': None, 'error': 'Bad desktop request'})
            continue
        request_id = request.get('id')
        try:
            reply({'id': request_id, 'result': answer(request)})
        except desktop_input.Refused as refused:
            reply({'id': request_id, 'error': str(refused)})
        except SystemExit as stopped:
            # screen.py says why it cannot read the screen (Accessibility not allowed, no app in front) this way.
            reply({'id': request_id, 'error': str(stopped.code) if stopped.code not in (None, 0) else 'Desktop operation stopped'})
        except ImportError as missing:
            reply({'id': request_id, 'error': f'Desktop input needs {missing.name or "a module"}; install pyautogui and check OS permissions'})
        except Exception as exc:  # noqa: BLE001 - one line for the server, never a traceback with screen contents
            name = type(exc).__name__
            if request.get('script') == 'screen':
                reply({'id': request_id, 'error': f'Could not read the screen: {name}'})
            else:
                reply({'id': request_id, 'error': f'Desktop input failed: {name}'})


if __name__ == '__main__':
    main()
