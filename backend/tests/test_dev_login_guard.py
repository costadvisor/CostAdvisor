"""The local review sign-in (/auth/dev-login) must be dead anywhere the
LOCAL_DEV_LOGIN switch is off, which is every deployed environment, and must
never sign in a real address even when it is on."""
from fastapi.testclient import TestClient

from app.main import app


def test_dev_login_is_not_found_without_the_switch(monkeypatch):
    monkeypatch.delenv("LOCAL_DEV_LOGIN", raising=False)
    c = TestClient(app)
    r = c.get("/auth/dev-login", params={"email": "maria.demo@aquaverde.example"}, follow_redirects=False)
    assert r.status_code == 404
    assert "ca_token" not in r.cookies


def test_dev_login_refuses_a_real_address_even_with_the_switch(monkeypatch):
    monkeypatch.setenv("LOCAL_DEV_LOGIN", "1")
    c = TestClient(app)
    r = c.get("/auth/dev-login", params={"email": "someone@example.com"}, follow_redirects=False)
    assert r.status_code in (403, 404)
    assert "ca_token" not in r.cookies
