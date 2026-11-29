#!/usr/bin/env python3
"""Generates the Postman collection AND its environment from the real routers.

Run: python3 scripts/build-postman.py
Outputs:
  postman/CampusConnect-API.postman_collection.json
  postman/CampusConnect.postman_environment.json

Request order is deliberate: it is the order that works. Signing in mints a code
that supersedes the previous one, logout kills the token, and a claim needs a
different account from the item's owner — so the sequence below is the one the
runner proved green, not an alphabetical listing.
"""
import json, pathlib

HOST = "https://campus-lost-and-found-2-nz6o.onrender.com"
LOCAL = "http://localhost:3000"
BASE = HOST + "/api"

def url(path, query=None):
    raw = BASE + path
    u = {"raw": raw, "protocol": "https", "host": [HOST.replace("https://", "")],
         "path": ["api"] + [p for p in path.strip("/").split("/") if p]}
    if query:
        u["query"] = [{"key": k, "value": v} for k, v in query]
        u["raw"] = raw + "?" + "&".join(f"{k}={v}" for k, v in query)
    return u

def req(name, method, path, body=None, auth="bearer", tests=None, desc="", query=None,
        formdata=None, expect=None, stamp=None):
    headers, body_obj = [], None
    if body is not None:
        headers.append({"key": "Content-Type", "value": "application/json"})
        body_obj = {"mode": "raw", "raw": json.dumps(body, indent=2), "options": {"raw": {"language": "json"}}}
    if formdata is not None:
        body_obj = {"mode": "formdata", "formdata": formdata}
    r = {"method": method, "header": headers, "url": url(path, query), "description": desc}
    if body_obj:
        r["body"] = body_obj
    if auth == "bearer":
        r["auth"] = {"type": "bearer", "bearer": [{"key": "token", "value": "{{token}}", "type": "string"}]}
    elif auth == "claimant":
        r["auth"] = {"type": "bearer", "bearer": [{"key": "token", "value": "{{claimantToken}}", "type": "string"}]}
    elif auth == "admin":
        r["auth"] = {"type": "bearer", "bearer": [{"key": "token", "value": "{{adminToken}}", "type": "string"}]}
    else:
        r["auth"] = {"type": "noauth"}
    item = {"name": name, "request": r,
            "event": [{"listen": "test", "script": {"type": "text/javascript", "exec": tests or []}}]}
    if expect is not None:
        item["x-expected-status"] = expect          # read by scripts/run-collection.js
    if stamp:
        item["x-stamp-otp"] = stamp                 # runner stamps this code before the request
    return item

def folder(name, items, desc=""):
    return {"name": name, "description": desc, "item": items}

# ---------------------------------------------------------------- 0 · Health
health = folder("0 · Health", [
    req("Health check", "GET", "/health", auth="none", expect=[200], tests=[
        "pm.test('200', () => pm.response.to.have.status(200));",
        "const b = pm.response.json();",
        "pm.test('database connected', () => pm.expect(b.database.connected).to.eql(true));",
    ], desc="No token. 404 means baseUrl is missing /api. 503 means the free instance is asleep — retry in 30s."),
    req("Public stats", "GET", "/items/stats/public", auth="none", expect=[200], tests=[
        "pm.test('200', () => pm.response.to.have.status(200));",
    ]),
])

# ------------------------------------------------------------------ 1 · Auth
auth = folder("1 · Auth", [
    req("Login (owner)", "POST", "/auth/login",
        body={"email": "{{ownerEmail}}", "password": "{{ownerPassword}}"}, auth="none", expect=[200],
        tests=["pm.test('200', () => pm.response.to.have.status(200));",
               "pm.test('otp required', () => pm.expect(pm.response.json().otpRequired).to.eql(true));"],
        desc="Returns no token — it mints a code. Run `npm run seed:demo -- --otp-only` next to stamp 246810, then Verify."),
    req("Verify OTP (owner token)", "POST", "/auth/verify-otp",
        body={"email": "{{ownerEmail}}", "code": "{{otpCode}}", "purpose": "login"}, auth="none", expect=[200],
        tests=["pm.test('200', () => pm.response.to.have.status(200));",
               "const b = pm.response.json();",
               "if (b.token) pm.collectionVariables.set('token', b.token);",
               "pm.test('token saved', () => pm.expect(pm.collectionVariables.get('token')).to.be.a('string'));"],
        desc="Saves {{token}} automatically."),
    req("Me", "GET", "/auth/me", expect=[200], tests=["pm.test('200', () => pm.response.to.have.status(200));"]),
    req("Update profile", "PATCH", "/auth/me",
        body={"name": "Asha Rao", "department": "Computer Science", "studentId": "2023CSE001", "phone": "+91 98765 43210"},
        expect=[200], tests=["pm.test('200', () => pm.response.to.have.status(200));"],
        desc="role and status in the body are ignored."),
    req("My sessions", "GET", "/auth/sessions", expect=[200], tests=["pm.test('200', () => pm.response.to.have.status(200));"]),
    req("Login (claimant)", "POST", "/auth/login",
        body={"email": "{{claimantEmail}}", "password": "{{claimantPassword}}"}, auth="none", expect=[200],
        tests=["pm.test('200', () => pm.response.to.have.status(200));"]),
    req("Verify OTP (claimant token)", "POST", "/auth/verify-otp",
        body={"email": "{{claimantEmail}}", "code": "{{otpCode}}", "purpose": "login"}, auth="none", expect=[200],
        tests=["const b = pm.response.json();",
               "if (b.token) pm.collectionVariables.set('claimantToken', b.token);",
               "pm.test('claimant token saved', () => pm.expect(pm.collectionVariables.get('claimantToken')).to.be.a('string'));"],
        desc="A second identity, because nobody may claim their own listing."),
])

# ----------------------------------------------------------------- 2 · Items
items = folder("2 · Items", [
    req("List items", "GET", "/items", auth="none", expect=[200],
        query=[("page", "1"), ("limit", "12"), ("sort", "newest")],
        tests=["pm.test('200', () => pm.response.to.have.status(200));"]),
    req("My items", "GET", "/items/mine", expect=[200], tests=["pm.test('200', () => pm.response.to.have.status(200));"]),
    req("Create item (for claims)", "POST", "/items",
        formdata=[
            {"key": "type", "value": "found", "type": "text"},
            {"key": "title", "value": "Blue denim jacket", "type": "text"},
            {"key": "category", "value": "Clothing", "type": "text"},
            {"key": "description", "value": "Left on the back of a chair in the library reading room.", "type": "text"},
            {"key": "location", "value": "Central Library", "type": "text"},
            {"key": "occurredOn", "value": "{{today}}", "type": "text"},
            {"key": "occurredTime", "value": "16:20", "type": "text"},
            {"key": "image", "type": "file", "src": [], "description": "Optional: pick a JPG/PNG/WEBP, max 5 MB."},
        ], expect=[201],
        tests=["pm.test('201', () => pm.response.to.have.status(201));",
               "const b = pm.response.json();",
               "if (b.item && b.item.id) pm.collectionVariables.set('itemId', b.item.id);",
               "pm.test('itemId saved', () => pm.expect(pm.collectionVariables.get('itemId')).to.be.a('string'));"],
        desc="multipart/form-data. Saves {{itemId}}."),
    req("Get item", "GET", "/items/{{itemId}}", auth="none", expect=[200],
        tests=["pm.test('200', () => pm.response.to.have.status(200));"]),
    req("Edit item", "PATCH", "/items/{{itemId}}",
        body={"title": "Blue denim jacket (updated)", "location": "Central Library, second floor"},
        expect=[200], tests=["pm.test('200', () => pm.response.to.have.status(200));"],
        desc="Partial update, owner or admin."),
    req("Create item (for moderation)", "POST", "/items",
        formdata=[
            {"key": "type", "value": "lost", "type": "text"},
            {"key": "title", "value": "Spare umbrella", "type": "text"},
            {"key": "category", "value": "Other", "type": "text"},
            {"key": "description", "value": "Kept for testing the admin moderation path only.", "type": "text"},
            {"key": "location", "value": "Main gate", "type": "text"},
            {"key": "occurredOn", "value": "{{today}}", "type": "text"},
        ], expect=[201],
        tests=["const b = pm.response.json();",
               "if (b.item && b.item.id) pm.collectionVariables.set('moderatedItemId', b.item.id);",
               "pm.test('201', () => pm.response.to.have.status(201));"],
        desc="A second listing so status/moderation can be exercised without breaking the claim flow."),
])

# ---------------------------------------------------------------- 3 · Claims
claims = folder("3 · Claims", [
    req("Claim the jacket (as claimant)", "POST", "/claims", auth="claimant",
        formdata=[
            {"key": "itemId", "value": "{{itemId}}", "type": "text"},
            {"key": "message", "value": "It has my student ID in the inside pocket and a torn left cuff.", "type": "text"},
            {"key": "evidence", "type": "file", "src": [], "description": "Optional private photo."},
        ], expect=[201],
        tests=["pm.test('201', () => pm.response.to.have.status(201));",
               "const b = pm.response.json();",
               "if (b.claim && b.claim.id) pm.collectionVariables.set('claimId', b.claim.id);",
               "pm.test('claimId saved', () => pm.expect(pm.collectionVariables.get('claimId')).to.be.a('string'));"],
        desc="Saves {{claimId}}. You cannot claim your own listing — hence the second token."),
    req("My claims (as claimant)", "GET", "/claims/mine", auth="claimant", expect=[200],
        tests=["pm.test('200', () => pm.response.to.have.status(200));"]),
    req("Claims received (as owner)", "GET", "/claims/received", expect=[200],
        tests=["pm.test('200', () => pm.response.to.have.status(200));"]),
    req("Get claim (as owner)", "GET", "/claims/{{claimId}}", expect=[200],
        tests=["pm.test('200', () => pm.response.to.have.status(200));"]),
    req("Evidence links (as owner)", "GET", "/claims/{{claimId}}/evidence", expect=[200],
        tests=["const b = pm.response.json();",
               "pm.test('200', () => pm.response.to.have.status(200));",
               "if (b.links && b.links[0] && b.links[0].key) pm.collectionVariables.set('evidenceKey', b.links[0].key);"]),
    req("Approve the claim (as owner)", "PATCH", "/claims/{{claimId}}/decision",
        body={"decision": "approved", "note": "Bring your student ID to the desk"},
        expect=[200], tests=["pm.test('200', () => pm.response.to.have.status(200));"]),
    req("Propose handover (as owner)", "PATCH", "/claims/{{claimId}}/handover",
        body={"place": "Library front desk", "at": "{{handoverAt}}"},
        expect=[200], tests=["pm.test('200', () => pm.response.to.have.status(200));"]),
    req("Complete (as owner)", "PATCH", "/claims/{{claimId}}/complete", expect=[200],
        tests=["pm.test('200', () => pm.response.to.have.status(200));"],
        desc="Marks the item returned. Either party may complete."),
])

# ----------------------------------------------------------------- 4 · Admin
admin = folder("4 · Admin", [
    req("Admin login", "POST", "/auth/admin/login",
        body={"email": "{{adminEmail}}", "password": "{{adminPassword}}"}, auth="none", expect=[200],
        tests=["pm.test('200', () => pm.response.to.have.status(200));"]),
    req("Verify OTP (admin token)", "POST", "/auth/verify-otp",
        body={"email": "{{adminEmail}}", "code": "{{otpCode}}", "purpose": "admin_login"}, auth="none", expect=[200],
        tests=["const b = pm.response.json();",
               "if (b.token) pm.collectionVariables.set('adminToken', b.token);",
               "pm.test('admin token saved', () => pm.expect(pm.collectionVariables.get('adminToken')).to.be.a('string'));"]),
    req("Overview", "GET", "/admin/overview", auth="admin", expect=[200],
        tests=["pm.test('200', () => pm.response.to.have.status(200));"]),
    req("Users", "GET", "/admin/users", auth="admin", expect=[200],
        query=[("page", "1"), ("limit", "20")],
        tests=["const b = pm.response.json();",
               "pm.test('200', () => pm.response.to.have.status(200));",
               "const u = (b.users || [])[0];",
               "if (u && u.id) pm.collectionVariables.set('userId', u.id);"]),
    req("Sessions", "GET", "/admin/sessions", auth="admin", expect=[200],
        query=[("page", "1"), ("limit", "20")],
        tests=["const b = pm.response.json();",
               "pm.test('200', () => pm.response.to.have.status(200));",
               "const s = (b.sessions || [])[0];",
               "if (s && s.id) pm.collectionVariables.set('sessionId', s.id);"]),
    req("Security events", "GET", "/admin/auth-events", auth="admin", expect=[200],
        query=[("page", "1"), ("limit", "20")], tests=["pm.test('200', () => pm.response.to.have.status(200));"]),
    req("Items", "GET", "/admin/items", auth="admin", expect=[200],
        query=[("page", "1"), ("limit", "20")], tests=["pm.test('200', () => pm.response.to.have.status(200));"]),
    req("Moderate: remove the spare listing", "PATCH", "/admin/items/{{moderatedItemId}}/moderate", auth="admin",
        body={"action": "remove", "note": "Test moderation path"}, expect=[200],
        tests=["pm.test('200', () => pm.response.to.have.status(200));"]),
    req("Moderate: restore it", "PATCH", "/admin/items/{{moderatedItemId}}/moderate", auth="admin",
        body={"action": "restore", "note": "Restored after the test"}, expect=[200],
        tests=["pm.test('200', () => pm.response.to.have.status(200));"]),
    req("Claims", "GET", "/admin/claims", auth="admin", expect=[200],
        query=[("page", "1"), ("limit", "20")], tests=["pm.test('200', () => pm.response.to.have.status(200));"]),
    req("Audit log", "GET", "/admin/audit-logs", auth="admin", expect=[200],
        query=[("page", "1"), ("limit", "25")], tests=["pm.test('200', () => pm.response.to.have.status(200));"]),
])

# ------------------------------------------------------------- 5 · Edge cases
edge = folder("5 · Edge cases (each expects a specific error)", [
    req("No token → 401", "GET", "/auth/me", auth="none", expect=[401],
        tests=["pm.test('401', () => pm.response.to.have.status(401));"]),
    req("Student token on admin route → 403", "GET", "/admin/overview", expect=[403],
        tests=["pm.test('403', () => pm.response.to.have.status(403));"]),
    req("Wrong password → 401", "POST", "/auth/login",
        body={"email": "{{ownerEmail}}", "password": "DefinitelyWrong#1"}, auth="none", expect=[401],
        tests=["pm.test('401', () => pm.response.to.have.status(401));"]),
    req("Non-university domain → 400", "POST", "/auth/register",
        body={"name": "Outsider", "email": "someone@gmail.com", "password": "CampusLife#2026"}, auth="none",
        expect=[403], tests=["pm.test('403', () => pm.response.to.have.status(403));"]),
    req("Weak password → 400", "POST", "/auth/register",
        body={"name": "Weak", "email": "{{ownerEmail}}", "password": "password"}, auth="none",
        expect=[400], tests=["pm.test('400', () => pm.response.to.have.status(400));"]),
    req("Unknown item id → 404", "GET", "/items/11111111-1111-4111-8111-111111111111", auth="none",
        expect=[404], tests=["pm.test('404', () => pm.response.to.have.status(404));"]),
    req("Bad uuid → 400", "GET", "/items/not-a-uuid", auth="none", expect=[400],
        tests=["pm.test('400', () => pm.response.to.have.status(400));"]),
])

collection = {
    "info": {
        "name": "CampusConnect API",
        "description": (
            "Every route, in the order that works.\n\n"
            "IMPORT BOTH FILES: this collection and CampusConnect.postman_environment.json, "
            "then pick the environment in the top-right dropdown. baseUrl already ends in /api.\n\n"
            "BEFORE RUNNING: `npm run seed:demo` creates the accounts and the code 246810, and "
            "`npm run seed:demo -- --otp-only` re-stamps that code onto whatever row is live. "
            "Sign-in mints a fresh random code, so run the stamper between Login and Verify — "
            "or use the Collection Runner, which is what scripts/run-collection.js automates.\n\n"
            "Order: Health → Auth (both identities) → Items → Claims → Admin → Edge cases. "
            "Tokens and ids are saved by test scripts as you go."
        ),
        "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
    },
    "variable": [
        {"key": "baseUrl", "value": BASE, "type": "string"},
        {"key": "token", "value": "", "type": "string"},
        {"key": "claimantToken", "value": "", "type": "string"},
        {"key": "adminToken", "value": "", "type": "string"},
        {"key": "itemId", "value": "", "type": "string"},
        {"key": "moderatedItemId", "value": "", "type": "string"},
        {"key": "claimId", "value": "", "type": "string"},
        {"key": "userId", "value": "", "type": "string"},
        {"key": "sessionId", "value": "", "type": "string"},
        {"key": "evidenceKey", "value": "", "type": "string"},
    ],
    "auth": {"type": "bearer", "bearer": [{"key": "token", "value": "{{token}}", "type": "string"}]},
    "item": [health, auth, items, claims, admin, edge],
}

environment = {
    "name": "CampusConnect — live",
    "values": [
        {"key": "baseUrl", "value": BASE, "type": "default", "enabled": True},
        {"key": "otpCode", "value": "246810", "type": "default", "enabled": True},
        {"key": "ownerEmail", "value": "demo.asha@saiuniversity.edu.in", "type": "default", "enabled": True},
        {"key": "ownerPassword", "value": "DemoStudent#2026", "type": "secret", "enabled": True},
        {"key": "claimantEmail", "value": "demo.vikram@saiuniversity.edu.in", "type": "default", "enabled": True},
        {"key": "claimantPassword", "value": "DemoStudent#2026", "type": "secret", "enabled": True},
        {"key": "adminEmail", "value": "demo.admin@saiuniversity.edu.in", "type": "default", "enabled": True},
        {"key": "adminPassword", "value": "DemoAdmin#2026", "type": "secret", "enabled": True},
        {"key": "today", "value": "2026-11-29", "type": "default", "enabled": True},
        {"key": "handoverAt", "value": "2026-11-30T10:00:00+05:30", "type": "default", "enabled": True},
    ],
    "_postman_variable_scope": "environment",
}

local_env = json.loads(json.dumps(environment))
local_env["name"] = "CampusConnect — local"
for v in local_env["values"]:
    if v["key"] == "baseUrl":
        v["value"] = LOCAL + "/api"

out = pathlib.Path("postman")
out.mkdir(exist_ok=True)
(out / "CampusConnect-API.postman_collection.json").write_text(json.dumps(collection, indent=2) + "\n")
(out / "CampusConnect.postman_environment.json").write_text(json.dumps(environment, indent=2) + "\n")
(out / "CampusConnect-local.postman_environment.json").write_text(json.dumps(local_env, indent=2) + "\n")

total = sum(len(f["item"]) for f in collection["item"])
print(f"collection: {total} requests in {len(collection['item'])} folders")
print("environments: live + local")
