"""Print a session cookie value (ca_token) for a local user, for headless screenshots.

    cd backend && ./venv/bin/python ../tools/shots/session_cookie.py alexis@staminachem.com

Local development only: signs with the JWT_SECRET in backend/.env.
"""
import sys
sys.path.insert(0, ".")
from app.database import SessionLocal, bypass_rls_var  # noqa: E402
from app.models import User  # noqa: E402
from app.routers.auth import create_jwt  # noqa: E402

email = sys.argv[1] if len(sys.argv) > 1 else "alexis@staminachem.com"
bypass_rls_var.set(True)
db = SessionLocal()
u = db.query(User).filter(User.email == email).first()
if not u:
    sys.exit(f"no user {email}")
print(create_jwt(u.id, expiry_hours=72))
