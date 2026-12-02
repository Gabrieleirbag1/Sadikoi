"""Starts Sadikoi-API for the App Store review video (CI only, never in production).

Same code as production, with: a throwaway SQLite database, Cloudflare's Turnstile test secret (always passes),
no emails (the device code is read from the database), and cookies allowed over plain http://localhost.

    python scripts/review-video/run_api.py <path of Sadikoi-API> <database path without .db>
"""
import os
import sys

api_root, db_name = sys.argv[1], sys.argv[2]
src = os.path.join(api_root, 'src')
sys.path.insert(0, src)
os.chdir(src)

import config  # noqa: E402

config.TURNSTILE_SECRET_KEY = '1x0000000000000000000000000000000AA'
config.BREVO_API_KEY = None

import app as api  # noqa: E402

api.main(db_name)
# The simulator talks to http://localhost: Secure cookies would never be sent back.
api.app.config['SESSION_COOKIE_SECURE'] = False
api.app.config['REMEMBER_COOKIE_SECURE'] = False
api.socketio.run(api.app, host='127.0.0.1', port=8082, debug=False, allow_unsafe_werkzeug=True)
