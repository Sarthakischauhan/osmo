import sys

from osmo_server.logins.store import main

raise SystemExit(main(sys.argv[1:]))
