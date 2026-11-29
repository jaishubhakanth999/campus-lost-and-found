#!/usr/bin/env python3
"""Public + unauthenticated Postman collection.

No login, no OTP, no tokens. Every request is deterministic:
  · public endpoints answer 200
  · every protected route answers 401 when called with no token
  · malformed input answers 400, unknown ids answer 404

Run: python3 scripts/build-postman-public.py
"""
import json, pathlib

HOST = "https://campus-lost-and-found-2-nz6o.onrender.com"
LOCAL = "http://localhost:3000"
BASE = HOST + "/api"
UUID = "11111111-1111-4111-8111-111111111111"

def url(path, query=None, root=False):
    # root=True for routes outside /api (security.txt is served at the site root)
    raw = (HOST if root else BASE) + path
    u = {"raw": raw, "protocol": "https", "host": [HOST.replace("https://", "")],
         "path": ([] if root else ["api"]) + [p for p in path.strip("/").split("/") if p]}
    if query:
        u["query"] = [{"key": k, "value": v} for k, v in query]
        u["raw"] = raw + "?" + "&".join(f"{k}={v}" for k, v in query)
    return u

def req(name, method, path, expect, body=None, query=None, desc="", bad_token=False, root=False):
    headers, body_obj = [], None
    if body is not None:
        headers.append({"key": "Content-Type", "value": "application/json"})
        body_obj = {"mode": "raw", "raw": json.dumps(body, indent=2), "options": {"raw": {"language": "json"}}}
    r = {"method": method, "header": headers, "url": url(path, query, root), "description": desc,
         "auth": {"type": "noauth"}}
    if body_obj:
        r["body"] = body_obj
    if bad_token:
        r["auth"] = {"type": "bearer", "bearer": [{"key": "token", "value": "{{badToken}}", "type": "string"}]}
    code = expect
    return {
        "name": name,
        "request": r,
        "x-expected-status": [code],
        "event": [{"listen": "test", "script": {"type": "text/javascript", "exec": [
            f"pm.test('{code}', () => pm.response.to.have.status({code}));",
        ]}}],
    }

def folder(name, items, desc=""):
    return {"name": name, "description": desc, "item": items}

public = folder("1 · Public — expect 200", [
    req("Health check", "GET", "/health", 200,
        desc="404 means baseUrl is missing /api. 503 means the free instance is asleep — wait 30s and retry."),
    req("Public stats", "GET", "/items/stats/public", 200),
    req("List items", "GET", "/items", 200, query=[("page", "1"), ("limit", "12")]),
    req("List items — filtered", "GET", "/items", 200, query=[("type", "found"), ("limit", "5")]),
    req("List items — search", "GET", "/items", 200, query=[("search", "wallet")]),
    req("Security contact", "GET", "/security.txt", 200, root=True,
        desc="Served at the site root, outside /api."),
])

protected = folder("2 · Protected — expect 401 (no token)", [
    req("Me", "GET", "/auth/me", 401),
    req("Update profile", "PATCH", "/auth/me", 401, body={"name": "Nobody"}),
    req("Change password", "POST", "/auth/change-password", 401,
        body={"currentPassword": "x", "newPassword": "CampusLife#2026"}),
    req("My sessions", "GET", "/auth/sessions", 401),
    req("Logout", "POST", "/auth/logout", 401),
    req("My items", "GET", "/items/mine", 401),
    req("Create item", "POST", "/items", 401,
        desc="401 comes before upload validation — the token is checked first."),
    req("Edit item", "PATCH", f"/items/{UUID}", 401, body={"title": "x"}),
    req("Change item status", "PATCH", f"/items/{UUID}/status", 401, body={"status": "closed"}),
    req("Delete item", "DELETE", f"/items/{UUID}", 401),
    req("File a claim", "POST", "/claims", 401, body={"itemId": UUID, "message": "x"}),
    req("My claims", "GET", "/claims/mine", 401),
    req("Claims received", "GET", "/claims/received", 401),
    req("Get claim", "GET", f"/claims/{UUID}", 401),
    req("Claim evidence", "GET", f"/claims/{UUID}/evidence", 401),
    req("Decide a claim", "PATCH", f"/claims/{UUID}/decision", 401, body={"decision": "approved"}),
    req("Withdraw a claim", "PATCH", f"/claims/{UUID}/withdraw", 401),
    req("Propose handover", "PATCH", f"/claims/{UUID}/handover", 401, body={"place": "Desk"}),
    req("Complete a claim", "PATCH", f"/claims/{UUID}/complete", 401),
    req("Private evidence file", "GET", f"/files/private/{UUID}", 401),
], "Every one of these must refuse an anonymous caller. A 200 here is a real security finding.")

admin = folder("3 · Admin — expect 401 (no token)", [
    req("Overview", "GET", "/admin/overview", 401),
    req("Users", "GET", "/admin/users", 401),
    req("Update user", "PATCH", f"/admin/users/{UUID}", 401, body={"status": "suspended"}),
    req("Sessions", "GET", "/admin/sessions", 401),
    req("Revoke session", "PATCH", f"/admin/sessions/{UUID}/revoke", 401),
    req("Security events", "GET", "/admin/auth-events", 401),
    req("Items", "GET", "/admin/items", 401),
    req("Moderate item", "PATCH", f"/admin/items/{UUID}/moderate", 401, body={"action": "remove"}),
    req("Force item status", "PATCH", f"/admin/items/{UUID}/status", 401, body={"status": "returned"}),
    req("Claims", "GET", "/admin/claims", 401),
    req("Decide claim", "PATCH", f"/admin/claims/{UUID}/decision", 401, body={"decision": "approved"}),
    req("Audit log", "GET", "/admin/audit-logs", 401),
])

badtoken = folder("4 · Bogus token — expect 401", [
    req("Me with a garbage token", "GET", "/auth/me", 401, bad_token=True),
    req("My items with a garbage token", "GET", "/items/mine", 401, bad_token=True),
    req("Admin overview with a garbage token", "GET", "/admin/overview", 401, bad_token=True),
], "A token that is not a valid JWT must be rejected, not treated as anonymous on protected routes.")

shapes = folder("5 · Input checks — 400 / 404", [
    req("Unknown item id → 404", "GET", f"/items/{UUID}", 404),
    req("Malformed id → 400", "GET", "/items/not-a-uuid", 400),
    req("Unknown route → 404", "GET", "/does-not-exist", 404),
    req("Bad pagination → 400", "GET", "/items", 400, query=[("limit", "1000")]),
    req("Wrong method → 404", "DELETE", "/items", 404),
])

collection = {
    "info": {
        "name": "CampusConnect — public & 401",
        "description": (
            "No login, no OTP, no tokens.\n\n"
            "Every request is deterministic: public endpoints return 200, and every\n"
            "protected route returns 401 when called without a token. Use it to prove the\n"
            "API is up and that nothing is accidentally open.\n\n"
            "Import this file AND CampusConnect.postman_environment.json, then pick the\n"
            "environment. baseUrl already ends in /api.\n\n"
            "A 200 in folders 2-4 is a real security finding, not a passing test."
        ),
        "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
    },
    "variable": [
        {"key": "baseUrl", "value": BASE, "type": "string"},
        {"key": "badToken", "value": "not.a.real.jwt", "type": "string"},
    ],
    "auth": {"type": "noauth"},
    "item": [public, protected, admin, badtoken, shapes],
}

environment = {
    "name": "CampusConnect — public",
    "values": [
        {"key": "baseUrl", "value": BASE, "type": "default", "enabled": True},
        {"key": "badToken", "value": "not.a.real.jwt", "type": "default", "enabled": True},
    ],
    "_postman_variable_scope": "environment",
}

local_env = json.loads(json.dumps(environment))
local_env["name"] = "CampusConnect — public (local)"
for v in local_env["values"]:
    if v["key"] == "baseUrl":
        v["value"] = LOCAL + "/api"

out = pathlib.Path("postman")
out.mkdir(exist_ok=True)
(out / "CampusConnect-Public.postman_collection.json").write_text(json.dumps(collection, indent=2) + "\n")
(out / "CampusConnect-Public.postman_environment.json").write_text(json.dumps(environment, indent=2) + "\n")
(out / "CampusConnect-Public-local.postman_environment.json").write_text(json.dumps(local_env, indent=2) + "\n")

total = sum(len(f["item"]) for f in collection["item"])
print(f"collection: {total} requests in {len(collection['item'])} folders")
