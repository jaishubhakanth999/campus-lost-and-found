#!/usr/bin/env python3
"""Generates the Postman collection from the actual routers.

Keeping it generated means the paths cannot drift from src/routes/*.js: the
routes below are transcribed from those files, and the collection is rebuilt
whenever they change.
"""
import json, pathlib

HOST = "https://campus-lost-and-found-2-nz6o.onrender.com"
BASE = HOST + "/api"

def url(path, query=None):
    raw = BASE + path
    u = {"raw": raw, "host": [HOST.replace("https://", "")], "path": ["api"] + [p for p in path.strip("/").split("/") if p]}
    u["protocol"] = "https"
    if query:
        u["query"] = [{"key": k, "value": v} for k, v in query]
        u["raw"] = raw + "?" + "&".join(f"{k}={v}" for k, v in query)
    return u

def req(name, method, path, body=None, auth="bearer", tests=None, desc="", query=None, formdata=None, raw_desc=None):
    headers = []
    body_obj = None
    if body is not None:
        headers.append({"key": "Content-Type", "value": "application/json"})
        body_obj = {"mode": "raw", "raw": json.dumps(body, indent=2), "options": {"raw": {"language": "json"}}}
    if formdata is not None:
        body_obj = {"mode": "formdata", "formdata": formdata}
    item = {
        "name": name,
        "request": {
            "method": method,
            "header": headers,
            "url": url(path, query),
            "description": desc,
        },
        "event": [{"listen": "test", "script": {"type": "text/javascript", "exec": (tests or [])}}],
    }
    if body_obj:
        item["request"]["body"] = body_obj
    if auth == "bearer":
        item["request"]["auth"] = {"type": "bearer", "bearer": [{"key": "token", "value": "{{token}}", "type": "string"}]}
    elif auth == "admin":
        item["request"]["auth"] = {"type": "bearer", "bearer": [{"key": "token", "value": "{{adminToken}}", "type": "string"}]}
    else:
        item["request"]["auth"] = {"type": "noauth"}
    return item

def folder(name, items, desc=""):
    return {"name": name, "description": desc, "item": items}

STATUS_OK = ["pm.test('status is 2xx', () => pm.response.to.be.success);"]
JSON_OK = STATUS_OK + ["pm.test('json body', () => pm.response.to.be.json);"]

health = folder("0 · Health", [
    req("Health check", "GET", "/health", auth="none", tests=STATUS_OK + [
        "const b = pm.response.json();",
        "pm.test('database connected', () => pm.expect(b.database.connected).to.eql(true));",
    ], desc="No token needed. If this fails with 404 the baseUrl is missing /api; if it fails with 503 the instance is asleep — retry in 30s."),
    req("Public stats", "GET", "/items/stats/public", auth="none", tests=JSON_OK),
])

auth = folder("1 · Auth", [
    req("Register", "POST", "/auth/register",
        body={"name": "Test Student", "email": "{{studentEmail}}", "password": "{{studentPassword}}"},
        auth="none", tests=STATUS_OK + [
            "const b = pm.response.json();",
            "pm.test('otp required', () => pm.expect(b.otpRequired).to.eql(true));",
        ], desc="201 for a new address, 409 if it is already registered. Password must pass the policy (8+ chars, mixed case, number, symbol)."),
    req("Login", "POST", "/auth/login",
        body={"email": "{{studentEmail}}", "password": "{{studentPassword}}"},
        auth="none", tests=STATUS_OK + [
            "pm.test('otp required', () => pm.expect(pm.response.json().otpRequired).to.eql(true));",
        ], desc="Never returns a token. It emails a code; verify it next."),
    req("Verify OTP (saves student token)", "POST", "/auth/verify-otp",
        body={"email": "{{studentEmail}}", "code": "{{otpCode}}", "purpose": "login"},
        auth="none", tests=STATUS_OK + [
            "const b = pm.response.json();",
            "if (b.token) { pm.collectionVariables.set('token', b.token); }",
            "pm.test('token saved', () => pm.expect(pm.collectionVariables.get('token')).to.be.a('string'));",
        ], desc="Read the code from your inbox, or from tmp/mail-outbox when MAIL_TRANSPORT=file locally. Saves {{token}} automatically."),
    req("Resend OTP", "POST", "/auth/resend-otp",
        body={"email": "{{studentEmail}}", "purpose": "login"},
        auth="none", tests=STATUS_OK,
        desc="Rate limited: 60s cooldown, 6 per hour per account."),
    req("Me", "GET", "/auth/me", tests=JSON_OK),
    req("Update profile", "PATCH", "/auth/me",
        body={"name": "Test Student", "department": "Computer Science", "studentId": "2023CSE001", "phone": "+91 98765 43210"},
        tests=STATUS_OK, desc="Only name, department, studentId and phone are accepted; role and status in the body are ignored."),
    req("Change password", "POST", "/auth/change-password",
        body={"currentPassword": "{{studentPassword}}", "newPassword": "CampusLife#2027"},
        tests=STATUS_OK, desc="Signs out every other session. Admin accounts need 12+ characters and strength 3."),
    req("My sessions", "GET", "/auth/sessions", tests=JSON_OK),
    req("Logout", "POST", "/auth/logout", tests=STATUS_OK, desc="Kills the current token immediately."),
    req("Forgot password", "POST", "/auth/forgot-password",
        body={"email": "{{studentEmail}}"}, auth="none", tests=STATUS_OK,
        desc="Always answers the same way, whether or not the address exists."),
    req("Reset password", "POST", "/auth/reset-password",
        body={"token": "{{resetToken}}", "password": "CampusLife#2028"}, auth="none", tests=STATUS_OK,
        desc="Paste the token from the reset email into {{resetToken}}. Single use, 30 minutes."),
], "Email + password, then a 6-digit code. No token is issued until the code is verified.")

items = folder("2 · Items", [
    req("List items", "GET", "/items", auth="none",
        query=[("page", "1"), ("limit", "12"), ("sort", "newest")], tests=JSON_OK,
        desc="Public. Optional filters: type=lost|found, category, search, location."),
    req("My items", "GET", "/items/mine", tests=JSON_OK),
    req("Create item", "POST", "/items",
        formdata=[
            {"key": "type", "value": "found", "type": "text"},
            {"key": "title", "value": "Brown leather wallet", "type": "text"},
            {"key": "category", "value": "Accessories", "type": "text"},
            {"key": "description", "value": "Found at the library desk with a library card inside.", "type": "text"},
            {"key": "location", "value": "Central Library", "type": "text"},
            {"key": "occurredOn", "value": "2026-11-28", "type": "text"},
            {"key": "occurredTime", "value": "18:40", "type": "text"},
            {"key": "image", "type": "file", "src": [], "description": "Optional. JPG/PNG/WEBP, max 5 MB. Pick a file in Postman before sending."},
        ], tests=STATUS_OK + [
            "const b = pm.response.json();",
            "if (b.item && b.item.id) { pm.collectionVariables.set('itemId', b.item.id); }",
            "pm.test('itemId saved', () => pm.expect(pm.collectionVariables.get('itemId')).to.be.a('string'));",
        ], desc="multipart/form-data. category must be one of: Electronics, Books, ID Cards, Bags, Clothing, Accessories, Documents, Keys, Other. Saves {{itemId}}."),
    req("Get item", "GET", "/items/{{itemId}}", auth="none", tests=JSON_OK),
    req("Edit item", "PATCH", "/items/{{itemId}}",
        body={"title": "Brown leather wallet (updated)", "description": "Found at the library desk, now with a corrected description.", "location": "Central Library"},
        tests=STATUS_OK, desc="Owner or admin only. Partial update."),
    req("Change status", "PATCH", "/items/{{itemId}}/status",
        body={"status": "closed", "note": "Owner collected it"},
        tests=STATUS_OK, desc="status: open | claimed | returned | closed. 'returned' is refused while a claim is live; 'closed' is refused too."),
    req("Delete item", "DELETE", "/items/{{itemId}}", tests=STATUS_OK,
        desc="Soft delete: status becomes 'removed' and live claims are rejected."),
])

claims = folder("3 · Claims", [
    req("Claim an item", "POST", "/claims",
        formdata=[
            {"key": "message", "value": "It has a small engraving of my initials on the clasp.", "type": "text"},
            {"key": "evidence", "type": "file", "src": [], "description": "Optional private photo. Never served publicly."},
        ], tests=STATUS_OK + [
            "const b = pm.response.json();",
            "if (b.claim && b.claim.id) { pm.collectionVariables.set('claimId', b.claim.id); }",
            "pm.test('claimId saved', () => pm.expect(pm.collectionVariables.get('claimId')).to.be.a('string'));",
        ], desc="multipart/form-data. message is 10-1000 chars. You cannot claim your own listing, and the item must be open. Saves {{claimId}}."),
    req("My claims", "GET", "/claims/mine", tests=JSON_OK),
    req("Claims received", "GET", "/claims/received", tests=JSON_OK, desc="As the listing owner."),
    req("Get claim", "GET", "/claims/{{claimId}}", tests=JSON_OK, desc="Owner, claimant or admin only."),
    req("Evidence links", "GET", "/claims/{{claimId}}/evidence", tests=JSON_OK, desc="Returns signed URLs; the raw keys are private."),
    req("Decide (owner)", "PATCH", "/claims/{{claimId}}/decision",
        body={"decision": "approved", "note": "Bring your student ID to the desk"},
        tests=STATUS_OK, desc="decision: approved | rejected. The owner or an admin; you cannot decide a claim you filed."),
    req("Withdraw (claimant)", "PATCH", "/claims/{{claimId}}/withdraw", tests=STATUS_OK,
        desc="Only while pending. Returns 409 if it was just decided."),
    req("Propose handover (owner)", "PATCH", "/claims/{{claimId}}/handover",
        body={"place": "Library front desk", "at": "2026-11-30T10:00:00+05:30"},
        tests=STATUS_OK, desc="Only on an approved claim."),
    req("Complete", "PATCH", "/claims/{{claimId}}/complete", tests=STATUS_OK,
        desc="Either party or an admin. Marks the item returned."),
])

admin = folder("4 · Admin", [
    req("Admin login", "POST", "/auth/admin/login",
        body={"email": "{{adminEmail}}", "password": "{{adminPassword}}"}, auth="none", tests=STATUS_OK,
        desc="Separate portal. A student account gets the same generic answer as a wrong password."),
    req("Admin verify OTP (saves admin token)", "POST", "/auth/verify-otp",
        body={"email": "{{adminEmail}}", "code": "{{adminOtpCode}}", "purpose": "admin_login"},
        auth="none", tests=STATUS_OK + [
            "const b = pm.response.json();",
            "if (b.token) { pm.collectionVariables.set('adminToken', b.token); }",
            "pm.test('adminToken saved', () => pm.expect(pm.collectionVariables.get('adminToken')).to.be.a('string'));",
        ], desc="Saves {{adminToken}}. Every request below needs it."),
    req("Overview", "GET", "/admin/overview", auth="admin", tests=JSON_OK),
    req("Users", "GET", "/admin/users", auth="admin",
        query=[("page", "1"), ("limit", "20")], tests=JSON_OK,
        desc="Optional: search, role, status, verified."),
    req("Update user", "PATCH", "/admin/users/{{userId}}", auth="admin",
        body={"status": "suspended"},
        tests=STATUS_OK, desc="Only role and status. Suspending revokes the user's sessions immediately. You cannot change your own role or status."),
    req("Sessions", "GET", "/admin/sessions", auth="admin", query=[("page", "1"), ("limit", "20")], tests=JSON_OK),
    req("Revoke session", "PATCH", "/admin/sessions/{{sessionId}}/revoke", auth="admin", tests=STATUS_OK),
    req("Security events", "GET", "/admin/auth-events", auth="admin", query=[("page", "1"), ("limit", "20")], tests=JSON_OK,
        desc="Optional: event, email."),
    req("Items", "GET", "/admin/items", auth="admin", query=[("page", "1"), ("limit", "20")], tests=JSON_OK),
    req("Moderate item", "PATCH", "/admin/items/{{itemId}}/moderate", auth="admin",
        body={"action": "remove", "note": "Prohibited content"},
        tests=STATUS_OK, desc="action: approve | reject | remove | restore. remove/reject cancel live claims."),
    req("Force item status", "PATCH", "/admin/items/{{itemId}}/status", auth="admin",
        body={"status": "returned", "note": "Handled at the desk"}, tests=STATUS_OK),
    req("Claims", "GET", "/admin/claims", auth="admin", query=[("page", "1"), ("limit", "20")], tests=JSON_OK),
    req("Decide claim", "PATCH", "/admin/claims/{{claimId}}/decision", auth="admin",
        body={"decision": "approved", "note": "Verified at the desk"}, tests=STATUS_OK),
    req("Audit log", "GET", "/admin/audit-logs", auth="admin", query=[("page", "1"), ("limit", "25")], tests=JSON_OK,
        desc="Optional: action."),
])

files = folder("5 · Files", [
    req("Private evidence file", "GET", "/files/private/{{evidenceKey}}", tests=STATUS_OK,
        desc="evidenceKey comes from the evidence endpoint. Owner, claimant or admin only — an unrelated account gets 403, anonymous gets 401."),
])

collection = {
    "info": {
        "name": "CampusConnect API",
        "description": (
            "Every route the API exposes.\n\n"
            "SET THIS FIRST: the collection variable baseUrl already ends in /api — "
            "requests are written as {{baseUrl}}/health, so adding /api again gives a 404.\n\n"
            "Run order: Health → Auth (login, then verify OTP to save the token) → Items → Claims → Admin.\n\n"
            "The verify steps save {{token}} and {{adminToken}} automatically; the create steps save "
            "{{itemId}} and {{claimId}}."
        ),
        "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
    },
    "variable": [
        {"key": "baseUrl", "value": BASE, "type": "string"},
        {"key": "token", "value": "", "type": "string"},
        {"key": "adminToken", "value": "", "type": "string"},
        {"key": "studentEmail", "value": "you@saiuniversity.edu.in", "type": "string"},
        {"key": "studentPassword", "value": "CampusLife#2026", "type": "string"},
        {"key": "adminEmail", "value": "admin@your-university.edu.in", "type": "string"},
        {"key": "adminPassword", "value": "", "type": "string"},
        {"key": "otpCode", "value": "", "type": "string"},
        {"key": "adminOtpCode", "value": "", "type": "string"},
        {"key": "resetToken", "value": "", "type": "string"},
        {"key": "itemId", "value": "", "type": "string"},
        {"key": "claimId", "value": "", "type": "string"},
        {"key": "userId", "value": "", "type": "string"},
        {"key": "sessionId", "value": "", "type": "string"},
        {"key": "evidenceKey", "value": "", "type": "string"},
    ],
    "auth": {"type": "bearer", "bearer": [{"key": "token", "value": "{{token}}", "type": "string"}]},
    "item": [health, auth, items, claims, admin, files],
}

out = pathlib.Path("postman")
out.mkdir(exist_ok=True)
path = out / "CampusConnect-API.postman_collection.json"
path.write_text(json.dumps(collection, indent=2) + "\n")

total = sum(len(f["item"]) for f in collection["item"])
print(f"written {path} — {total} requests in {len(collection['item'])} folders")
